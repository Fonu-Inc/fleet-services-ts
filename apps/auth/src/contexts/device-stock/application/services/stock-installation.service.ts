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
import { DeviceStockWaitlistRepository, type StockTx } from '../../infrastructure/persistence/device-stock-waitlist.repository';
import { StockInstallationRepository, type PaidStockBatch } from '../../infrastructure/persistence/stock-installation.repository';

type BookingInput = { offerId?: unknown; date?: unknown; timeSlot?: unknown; vehicleIds?: unknown; contactName?: unknown; contactPhone?: unknown; contactEmail?: unknown; notes?: unknown };

/** The site contact's email is optional; when given it must look like one. */
export function checkedContactEmail(value: unknown): string | null {
  const email = typeof value === 'string' ? value.trim() : '';
  if (!email) return null;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid contact email or leave it empty');
  return email;
}

/** Optional notes for the installer, up to 1000 characters. */
export function checkedNotes(value: unknown): string | null {
  const notes = typeof value === 'string' ? value.trim() : '';
  if (!notes) return null;
  if (notes.length > 1000) throw new BadRequestException('Installation notes must be 1000 characters or fewer');
  return notes;
}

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

function bookingView(batch: PaidStockBatch) {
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
    @Inject(StockInstallationRepository) private readonly installationStock: StockInstallationRepository,
    @Optional() @Inject(INSTALLER_POOL) private readonly pool?: InstallerPool,
  ) {}

  async options(tenantId: string, requestId: string) {
    return this.stock.atomic(async tx => {
      const request = await this.request(tx, tenantId, requestId);
      const batches = await this.installationStock.paidBatches(tx, tenantId, requestId);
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
          ? await this.installationStock.vehicles(tx, tenantId) : [],
      };
    });
  }

  async slots(tenantId: string, requestId: string, date: unknown, offerId?: string) {
    const day = checkedDay(date);
    const request = await this.stock.atomic(tx => this.request(tx, tenantId, requestId));
    if (!request.location || !request.state) return [];
    const everyone = await this.installers.findActive();
    const pool = this.pool ? await this.pool.eligible(everyone) : everyone;
    const partners = await this.stock.atomic(tx => this.installationStock.partnersOf(tx, tenantId, requestId, offerId));
    const candidates = partners.length ? pool.filter(i => i.partnerId && partners.includes(i.partnerId)) : pool;
    const max = this.config.fleet.installerMaxScheduledJobs;
    const active = await this.orders.countByInstaller(candidates.map(i => i.id));
    const bookings = await this.stock.atomic(tx => this.installationStock.activeBookingsOn(tx, day));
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
      return this.installationStock.bookingFor(tx, tenantId, offerId, requestId);
    });
    let existing = await findBooking();
    if (!existing && !(await this.slots(tenantId, requestId, input.date, offerId)).includes(input.timeSlot as InstallationTimeSlot)) {
      existing = await findBooking();
      if (!existing) throw new ConflictException('This installation slot is no longer available. Choose another time.');
    }
    const orderId = existing ?? await this.stock.atomic(async tx => {
      // The stock lock serializes the vehicle/offer check and insert; the order and all its units commit together.
      const request = await this.request(tx, tenantId, requestId);
      const offer = await this.installationStock.paidOffer(tx, offerId, tenantId, requestId);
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
      const contactEmail = checkedContactEmail(input.contactEmail);
      const notes = checkedNotes(input.notes);
      const ids = input.vehicleIds;
      if (!Array.isArray(ids) || ids.length !== offer.quantity || new Set(ids).size !== ids.length
        || ids.some(id => typeof id !== 'string' || id.length < 1 || id.length > 64)) {
        throw new BadRequestException('Select one distinct vehicle per paid device');
      }
      const devices = await this.installationStock.installableDevices(tx, offerId, tenantId);
      if (devices.length !== offer.quantity) throw new ConflictException('The paid devices are still being prepared. Try again shortly.');
      const vehicles = await this.installationStock.vehicles(tx, tenantId, ids);
      if (vehicles.length !== ids.length) throw new ConflictException('One or more selected vehicles are unavailable. Choose other vehicles.');
      const id = randomUUID();
      const now = new Date();
      const sequence = await this.installationStock.nextOrderNumber(tx);
      const order: StoredInstallationOrder = {
        id, tenantId, applicationId: null, stockOfferId: offerId,
        stockInstallation: { requestId, customerName: offer.organisation, customerEmail: offer.email, contactEmail, vehicles },
        orderNumber: buildOrderNumber(sequence), scheduledDate: day, timeSlot: slot,
        addressLine: (request.address || request.location).slice(0, 200), city: request.city, state: request.state,
        latitude: request.latitude, longitude: request.longitude,
        siteContactName: contactName, siteContactPhone: contactPhone, notes, installerNotes: null,
        installerId: null, status: 'unassigned', preExceptionStatus: null, assignedAt: null, acceptedAt: null,
        startedAt: null, issueReportedAt: null, completedAt: null, cancelledAt: null, reminderSentAt: null,
        createdAt: now, updatedAt: now,
      };
      await tx.insert(InstallationOrderRecord, { ...order, requiredCapabilities: ['device_installation'] });
      const [partnerId] = await this.installationStock.partnersOf(tx, tenantId, requestId, offerId);
      if (partnerId) await this.installationStock.setOrderPartner(tx, id, partnerId);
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

  private async request(tx: StockTx, tenantId: string, requestId: string) {
    const row = await this.installationStock.setupRequest(tx, tenantId, requestId);
    if (!row) throw new NotFoundException('Device request not found');
    return row;
  }
}
