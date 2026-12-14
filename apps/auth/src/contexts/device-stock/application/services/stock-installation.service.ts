import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { lagosToday } from '@shared/devices';
import { errorMessage, orFallback } from '@shared/errors';
import { AppConfigService } from '@shared/config';
import { chooseInstaller } from '@auth/installation/domain/assign-installer';
import {
  ACTIVE_JOB_STATUSES, assertSchedulable, bookingDay, buildOrderNumber, INSTALLATION_TIME_SLOTS, type InstallationTimeSlot,
} from '@auth/installation/domain/installation-order';
import {
  INSTALLATION_ORDER_REPOSITORY, type InstallationOrderRepository, type InstallationVehicle, type StoredInstallationOrder,
} from '@auth/installation/domain/installation-order.repository';
import { INSTALLER_REPOSITORY, type InstallerRepository } from '@auth/installation/domain/installer.repository';
import { INSTALLER_POOL, type InstallerPool } from '@auth/installation/domain/ports/installer-pool.port';
import { InstallerAssignmentService } from '@auth/installation/application/services/installer-assignment.service';
import { assignedNotice, InstallerNotifier } from '@auth/installation/application/services/installer-notifier.service';
import { InstallationDeviceAssignmentRecord, InstallationOrderRecord } from '@auth/installation/infrastructure/persistence/installation-orm';
import { DeviceStockWaitlistRepository } from '../../infrastructure/persistence/device-stock-waitlist.repository';

type Tx = Parameters<Parameters<DeviceStockWaitlistRepository['atomic']>[0]>[0];
type RequestRow = { id: string; preferred_date: string | null; vehicle_id: string | null; location: string | null; address: string | null; city: string | null; state: string | null };
type Batch = { id: string; quantity: number; manufacturer: string; model: string; assigned: number; order_id: string | null; order_status: string | null; date: Date | string | null; time_slot: InstallationTimeSlot | null };
type BookingInput = { offerId?: unknown; date?: unknown; timeSlot?: unknown; vehicleIds?: unknown; contactName?: unknown; contactPhone?: unknown };

function checkedDay(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequestException('Choose an installation date');
  try {
    const day = bookingDay(value);
    if (day.toISOString().slice(0, 10) !== value) throw new Error('Choose a valid date');
    assertSchedulable(day, lagosToday(new Date()));
    return day;
  } catch (error) {
    throw new BadRequestException(error instanceof Error ? error.message : 'Choose a valid date');
  }
}

function bookingView(batch: Batch) {
  return batch.order_id ? {
    id: batch.order_id,
    status: batch.order_status,
    date: new Date(batch.date!).toISOString().slice(0, 10),
    timeSlot: batch.time_slot,
  } : null;
}

@Injectable()
export class StockInstallationService {
  private readonly logger = new Logger(StockInstallationService.name);

  constructor(
    @Inject(DeviceStockWaitlistRepository) private readonly stock: DeviceStockWaitlistRepository,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(InstallerAssignmentService) private readonly assignment: InstallerAssignmentService,
    @Inject(InstallerNotifier) private readonly notifier: InstallerNotifier,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Optional() @Inject(INSTALLER_POOL) private readonly pool?: InstallerPool,
  ) {}

  async options(tenantId: string, requestId: string) {
    return this.stock.atomic(async tx => {
      const request = await this.request(tx, tenantId, requestId);
      const batches = await tx.execute<Batch[]>(`select o.id, o.quantity, m.manufacturer, m.model, j.id order_id, j.status order_status,
        j.scheduled_date date, j.time_slot,
        (select count(*)::int from device_stock_offer_units u join fleet_devices d on d.id = u.device_id
          where u.offer_id = o.id and u.state = 'assigned' and d.tenant_id = r.tenant_id
          and d.vehicle_id is null and d.lifecycle_status not in ('faulty','suspended','decommissioned')
          and not exists (select 1 from installation_device_assignments a where a.fleet_device_id = d.id)) assigned
        from device_stock_waitlist r join device_stock_offers o on o.request_id = r.id
        join system_device_models m on m.id = r.catalog_id left join installation_orders j on j.stock_offer_id = o.id
        where r.tenant_id = ? and (r.id = ? or r.replaces_request_id = ?) and r.application_id is null
          and o.state = 'paid' order by o.paid_at, o.id`, [tenantId, requestId, requestId]);
      return {
        location: request.location,
        preferredDate: request.preferred_date?.slice(0, 10) ?? null,
        preferredVehicleId: request.vehicle_id,
        batches: batches.map(batch => ({
          offerId: batch.id, quantity: batch.quantity, manufacturer: batch.manufacturer, model: batch.model,
          canBook: !batch.order_id && batch.assigned === batch.quantity && Boolean(request.location),
          booking: bookingView(batch),
        })),
        vehicles: batches.some(batch => !batch.order_id && batch.assigned === batch.quantity)
          ? await this.vehicles(tx, tenantId) : [],
      };
    });
  }

  async slots(tenantId: string, requestId: string, date: unknown, offerId?: string) {
    const day = checkedDay(date);
    const request = await this.stock.atomic(tx => this.request(tx, tenantId, requestId));
    if (!request.location || !request.state) return [];
    const everyone = await this.installers.findActive();
    const pool = this.pool ? await this.pool.eligible(everyone) : everyone;
    const partners = await this.stock.atomic(tx => this.partnersOf(tx, tenantId, requestId, offerId));
    const candidates = partners.length ? pool.filter(i => i.partnerId && partners.includes(i.partnerId)) : pool;
    const max = this.config.fleet.installerMaxScheduledJobs;
    const active = await this.orders.countByInstaller(candidates.map(i => i.id));
    const bookings = await this.stock.atomic(tx => tx.execute<{ installer_id: string; time_slot: string }[]>(
      'select installer_id,time_slot from installation_orders where scheduled_date = ? and status in (?)',
      [day, [...ACTIVE_JOB_STATUSES]],
    ));
    const load = new Map<string,number>();
    for (const row of active) {
      if (ACTIVE_JOB_STATUSES.includes(row.status)) load.set(row.installerId, (load.get(row.installerId) ?? 0) + row.count);
    }
    return INSTALLATION_TIME_SLOTS.filter(slot => Boolean(chooseInstaller(candidates,
      { scheduledDate: day, timeSlot: slot, state: request.state!, city: request.city ?? undefined },
      load, new Set(bookings.filter(row => row.time_slot === slot).map(row => row.installer_id)), max,
    )));
  }

  async book(tenantId: string, requestId: string, input: BookingInput) {
    if (typeof input?.offerId !== 'string' || !input.offerId || input.offerId.length > 64) throw new BadRequestException('Select a paid offer');
    const offerId = input.offerId;
    const findBooking = () => this.stock.atomic(async tx => {
      await this.request(tx, tenantId, requestId);
      const [row] = await tx.execute<{ id: string }[]>(`select id from installation_orders where tenant_id = ? and stock_offer_id = ?
        and stock_installation->>'requestId' = ?`, [tenantId, offerId, requestId]);
      return row?.id;
    });
    let existing = await findBooking();
    if (!existing && !(await this.slots(tenantId, requestId, input.date, offerId)).includes(input.timeSlot as InstallationTimeSlot)) {
      existing = await findBooking();
      if (!existing) throw new ConflictException('This installation slot is no longer available. Choose another time.');
    }
    const orderId = existing ?? await this.stock.atomic(async tx => {
      // The stock lock serializes the vehicle/offer check and insert; the order and all its units commit together.
      const request = await this.request(tx, tenantId, requestId);
      const [offer] = await tx.execute<{ id: string; quantity: number; organisation: string; email: string; manufacturer: string; model: string; order_id: string | null }[]>(`
        select o.id, o.quantity, r.organisation, r.email, m.manufacturer, m.model, j.id order_id
          from device_stock_offers o join device_stock_waitlist r on r.id = o.request_id
          join system_device_models m on m.id = r.catalog_id left join installation_orders j on j.stock_offer_id = o.id
          where o.id = ? and r.tenant_id = ? and (r.id = ? or r.replaces_request_id = ?) and o.state = 'paid'
            and r.application_id is null`, [offerId, tenantId, requestId, requestId]);
      if (!offer) throw new NotFoundException('Paid device offer not found');
      if (offer.order_id) return offer.order_id;
      if (!request.location || !request.state || !request.city) throw new ConflictException('This request has no active pickup location. Contact support to update it.');
      const day = checkedDay(input.date);
      const slot = input.timeSlot as InstallationTimeSlot;
      if (!INSTALLATION_TIME_SLOTS.includes(slot)) throw new BadRequestException('Choose an installation time');
      const contactName = typeof input.contactName === 'string' ? input.contactName.trim() : '';
      const contactPhone = typeof input.contactPhone === 'string' ? input.contactPhone.trim() : '';
      if (!contactName || contactName.length > 80 || !/^\+?[0-9]{7,18}$/.test(contactPhone)) {
        throw new BadRequestException('Enter a contact name and valid phone number');
      }
      const ids = input.vehicleIds;
      if (!Array.isArray(ids) || ids.length !== offer.quantity || new Set(ids).size !== ids.length
        || ids.some(id => typeof id !== 'string' || id.length < 1 || id.length > 64)) {
        throw new BadRequestException('Select one distinct vehicle per paid device');
      }
      const devices = await tx.execute<{ id: string }[]>(`select d.id from device_stock_offer_units u
        join fleet_devices d on d.id = u.device_id where u.offer_id = ? and u.state = 'assigned'
          and d.tenant_id = ? and d.vehicle_id is null and d.lifecycle_status not in ('faulty','suspended','decommissioned')
          and not exists (select 1 from installation_device_assignments a where a.fleet_device_id = d.id)
        order by d.id`, [offerId, tenantId]);
      if (devices.length !== offer.quantity) throw new ConflictException('The paid devices are still being prepared. Try again shortly.');
      const vehicles = await this.vehicles(tx, tenantId, ids);
      if (vehicles.length !== ids.length) throw new ConflictException('One or more selected vehicles are unavailable. Choose other vehicles.');
      const id = randomUUID();
      const now = new Date();
      const [sequence] = await tx.execute<{ value: string }[]>("select nextval('installation_order_number_seq') value");
      const order: StoredInstallationOrder = {
        id, tenantId, applicationId: null, stockOfferId: offerId,
        stockInstallation: { requestId, customerName: offer.organisation, customerEmail: offer.email, vehicles },
        orderNumber: buildOrderNumber(Number(sequence.value)), scheduledDate: day, timeSlot: slot,
        addressLine: (request.address || request.location).slice(0, 200), city: request.city, state: request.state,
        siteContactName: contactName, siteContactPhone: contactPhone, notes: null, installerNotes: null,
        installerId: null, status: 'unassigned', preExceptionStatus: null, assignedAt: null, acceptedAt: null,
        startedAt: null, issueReportedAt: null, completedAt: null, cancelledAt: null, reminderSentAt: null,
        createdAt: now, updatedAt: now,
      };
      await tx.insert(InstallationOrderRecord, { ...order, requiredCapabilities: ['device_installation'] });
      const [partnerId] = await this.partnersOf(tx, tenantId, requestId, offerId);
      if (partnerId) await tx.execute('update installation_orders set partner_id = ? where id = ?', [partnerId, id]);
      for (const [index, device] of devices.entries()) {
        await tx.insert(InstallationDeviceAssignmentRecord, {
          id: randomUUID(), orderId: id, deviceIndex: index + 1, vehicleId: ids[index], fleetDeviceId: device.id,
          expectedManufacturer: offer.manufacturer, expectedModel: offer.model, createdAt: now,
        });
      }
      return id;
    });
    const order = await this.orders.findById(orderId);
    if (order?.status === 'unassigned') {
      // If the slot filled concurrently, the existing installation sweep retries the unassigned job.
      await orFallback(
        async () => {
          const assigned = await (await this.assignment.assigner())(order, new Date());
          if (assigned) await this.notifier.notify(assignedNotice(assigned.order, new Date()));
        },
        undefined,
        (error) => this.logger.warn(`stock_installation_assignment_pending:${orderId}:${errorMessage(error)}`),
      );
    }
    return { id: orderId, status: (await this.orders.findById(orderId))?.status ?? 'unassigned' };
  }

  /** The device partners whose units are on the request's paid offers, most units first; empty for unpartnered stock. */
  private async partnersOf(tx: Tx, tenantId: string, requestId: string, offerId?: string): Promise<string[]> {
    const rows = await tx.execute<{ partner_id: string }[]>(`select p.partner_id from device_stock_waitlist r
      join device_stock_offers o on o.request_id = r.id join device_stock_offer_units u on u.offer_id = o.id
      join fleet_devices d on d.id = u.device_id join device_partner_restocks p on p.imei = d.imei and p.status = 'approved'
      where r.tenant_id = ? and (r.id = ? or r.replaces_request_id = ?) and o.state = 'paid' and (?::text is null or o.id = ?)
      group by p.partner_id order by count(*) desc, p.partner_id`,
    [tenantId, requestId, requestId, offerId ?? null, offerId ?? null]);
    return rows.map(r => r.partner_id);
  }

  private async request(tx: Tx, tenantId: string, requestId: string) {
    const [row] = await tx.execute<RequestRow[]>(`select f.id, f.preferred_date, f.vehicle_id,
      p.name location, p.address, p.area city, p.state from fleet_device_setup_requests f
      left join pickup_locations p on p.id = f.pickup_location_id and p.active
      where f.id = ? and f.tenant_id = ? and f.status not in ('cancelled','rejected')`, [requestId, tenantId]);
    if (!row) throw new NotFoundException('Device request not found');
    return row;
  }

  private vehicles(tx: Tx, tenantId: string, ids?: string[]) {
    return tx.execute<InstallationVehicle[]>(`select v.id, v.plate_number "registrationNumber",
      coalesce(v.type, 'other') "vehicleType", coalesce(v.make, '') make, v.model, v.year, v.vin "chassisNumber", null color
      from fleet_vehicles v where v.tenant_id = ? and v.status = 'active' and nullif(trim(v.plate_number),'') is not null
        and not exists(select 1 from fleet_devices d where d.tenant_id = v.tenant_id and d.vehicle_id = v.id
          and d.lifecycle_status not in ('faulty','decommissioned'))
        and not exists(select 1 from installation_device_assignments a join installation_orders j on j.id = a.order_id
          where a.vehicle_id = v.id and j.tenant_id = v.tenant_id and j.status not in ('cancelled','completed'))
        ${ids ? 'and v.id in (?)' : ''} order by v.plate_number, v.id`, ids ? [tenantId, ids] : [tenantId]);
  }
}
