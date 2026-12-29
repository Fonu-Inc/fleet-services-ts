import { vehiclePapersPendingSql } from '@shared/devices';
import { Injectable } from '@nestjs/common';
import { ACTIVE_JOB_STATUSES, type InstallationTimeSlot } from '@auth/installation/domain/installation-order';
import type { InstallationVehicle } from '@auth/installation/domain/installation-order.repository';
import type { StockTx } from './device-stock-waitlist.repository';

export type StockSetupRequest = { id: string; preferred_date: string | null; vehicle_id: string | null; location: string | null; address: string | null; city: string | null; state: string | null; latitude: number | null; longitude: number | null };
export type PaidStockBatch = { id: string; quantity: number; manufacturer: string; model: string; assigned: number; order_id: string | null; order_status: string | null; date: Date | string | null; time_slot: InstallationTimeSlot | null };
export type PaidStockOffer = { id: string; quantity: number; organisation: string; email: string; manufacturer: string; model: string; order_id: string | null };

/** Installation booking queries for paid tenant stock; every method runs in the caller's transaction. */
@Injectable()
export class StockInstallationRepository {
  /** Paid stock offers of the request, or the pay-first order that is both its own request and its own offer. */
  paidBatches(tx: StockTx, tenantId: string, requestId: string) {
    return tx.execute<PaidStockBatch[]>(`(select o.id, o.quantity, m.manufacturer, m.model, j.id order_id, j.status order_status,
        j.scheduled_date date, j.time_slot,
        (select count(*)::int from device_stock_offer_units u join fleet_devices d on d.id = u.device_id
          where u.offer_id = o.id and u.state = 'assigned' and d.tenant_id = r.tenant_id
          and d.vehicle_id is null and d.lifecycle_status not in ('faulty','suspended','decommissioned')
          and not exists (select 1 from installation_device_assignments a where a.fleet_device_id = d.id)) assigned
        from device_stock_waitlist r join device_stock_offers o on o.request_id = r.id
        join system_device_models m on m.id = r.catalog_id left join installation_orders j on j.stock_offer_id = o.id
        where r.tenant_id = ? and (r.id = ? or r.replaces_request_id = ?) and r.application_id is null
          and o.state = 'paid' order by o.paid_at, o.id)
        union all
        select o.id, o.quantity, o.manufacturer, o.model, j.id order_id, j.status order_status, j.scheduled_date date, j.time_slot,
        (select count(*)::int from device_order_units u join fleet_devices d on d.id = u.device_id
          where u.order_id = o.id and u.removed_at is null and d.tenant_id = o.tenant_id and d.vehicle_id is null and d.lifecycle_status not in ('faulty','suspended','decommissioned')
          and not exists (select 1 from installation_device_assignments a where a.fleet_device_id = d.id)) assigned
        from device_orders o left join installation_orders j on j.stock_offer_id = o.id
        where o.tenant_id = ? and o.id = ? and o.state = 'allocated'`, [tenantId, requestId, requestId, tenantId, requestId]);
  }

  activeBookingsOn(tx: StockTx, day: Date) {
    return tx.execute<{ installer_id: string; time_slot: string }[]>(
      'select installer_id,time_slot from installation_orders where scheduled_date = ? and status in (?)',
      [day, [...ACTIVE_JOB_STATUSES]],
    );
  }

  async bookingFor(tx: StockTx, tenantId: string, offerId: string, requestId: string) {
    const [row] = await tx.execute<{ id: string }[]>(`select id from installation_orders where tenant_id = ? and stock_offer_id = ?
        and stock_installation->>'requestId' = ?`, [tenantId, offerId, requestId]);
    return row?.id;
  }

  async paidOffer(tx: StockTx, offerId: string, tenantId: string, requestId: string): Promise<PaidStockOffer | undefined> {
    const [offer] = await tx.execute<PaidStockOffer[]>(`
        select o.id, o.quantity, r.organisation, r.email, m.manufacturer, m.model, j.id order_id
          from device_stock_offers o join device_stock_waitlist r on r.id = o.request_id
          join system_device_models m on m.id = r.catalog_id left join installation_orders j on j.stock_offer_id = o.id
          where o.id = ? and r.tenant_id = ? and (r.id = ? or r.replaces_request_id = ?) and o.state = 'paid'
            and r.application_id is null
        union all
        select o.id, o.quantity, o.organisation, o.email, o.manufacturer, o.model, j.id order_id
          from device_orders o left join installation_orders j on j.stock_offer_id = o.id
          where o.id = ? and o.tenant_id = ? and o.id = ? and o.state = 'allocated'`, [offerId, tenantId, requestId, requestId, offerId, tenantId, requestId]);
    return offer;
  }

  /** Assigned units of the offer that are not fitted or booked yet. */
  installableDevices(tx: StockTx, offerId: string, tenantId: string) {
    return tx.execute<{ id: string }[]>(`select d.id from device_stock_offer_units u
        join fleet_devices d on d.id = u.device_id where u.offer_id = ? and u.state = 'assigned'
          and d.tenant_id = ? and d.vehicle_id is null and d.lifecycle_status not in ('faulty','suspended','decommissioned')
          and not exists (select 1 from installation_device_assignments a where a.fleet_device_id = d.id)
        union
        select d.id from device_order_units u join device_orders o on o.id = u.order_id join fleet_devices d on d.id = u.device_id
          where u.order_id = ? and u.removed_at is null and o.tenant_id = ? and d.tenant_id = o.tenant_id and d.vehicle_id is null and d.lifecycle_status not in ('faulty','suspended','decommissioned')
          and not exists (select 1 from installation_device_assignments a where a.fleet_device_id = d.id)
        order by id`, [offerId, tenantId, offerId, tenantId]);
  }

  async nextOrderNumber(tx: StockTx) {
    const [sequence] = await tx.execute<{ value: string }[]>("select nextval('installation_order_number_seq') value");
    return Number(sequence.value);
  }

  async setOrderPartner(tx: StockTx, orderId: string, partnerId: string) {
    await tx.execute('update installation_orders set partner_id = ? where id = ?', [partnerId, orderId]);
  }

  /** The device partners whose units are on the request's paid offers, most units first; empty for unpartnered stock. */
  async partnersOf(tx: StockTx, tenantId: string, requestId: string, offerId?: string): Promise<string[]> {
    const rows = await tx.execute<{ partner_id: string }[]>(`select partner_id from (
        select p.partner_id::text partner_id from device_stock_waitlist r
        join device_stock_offers o on o.request_id = r.id join device_stock_offer_units u on u.offer_id = o.id
        join fleet_devices d on d.id = u.device_id join device_partner_restocks p on p.imei = d.imei and p.status = 'approved'
        where r.tenant_id = ? and (r.id = ? or r.replaces_request_id = ?) and o.state = 'paid' and (?::text is null or o.id = ?)
        union all
        select u.partner_id from device_orders o join device_order_units u on u.order_id = o.id and u.removed_at is null
        where o.tenant_id = ? and o.id = ? and o.state = 'allocated' and u.partner_id is not null and (?::text is null or o.id = ?)
      ) units group by partner_id order by count(*) desc, partner_id`,
    [tenantId, requestId, requestId, offerId ?? null, offerId ?? null, tenantId, requestId, offerId ?? null, offerId ?? null]);
    return rows.map(r => r.partner_id);
  }

  async setupRequest(tx: StockTx, tenantId: string, requestId: string): Promise<StockSetupRequest | undefined> {
    const [row] = await tx.execute<StockSetupRequest[]>(`select f.id, f.preferred_date, f.vehicle_id,
      p.name location, p.address, p.area city, p.state, p.latitude, p.longitude from fleet_device_setup_requests f
      left join pickup_locations p on p.id = f.pickup_location_id and p.active
      where f.id = ? and f.tenant_id = ? and f.status not in ('cancelled','rejected')`, [requestId, tenantId]);
    return row;
  }

  /** Active, plated vehicles with no fitted device, no open installation and no papers still to clear. */
  vehicles(tx: StockTx, tenantId: string, ids?: string[]) {
    return tx.execute<InstallationVehicle[]>(`select v.id, v.plate_number "registrationNumber",
      coalesce(v.type, 'other') "vehicleType", coalesce(v.make, '') make, v.model, v.year, v.vin "chassisNumber", null color
      from fleet_vehicles v where v.tenant_id = ? and v.status = 'active' and nullif(trim(v.plate_number),'') is not null
        and not exists(select 1 from fleet_devices d where d.tenant_id = v.tenant_id and d.vehicle_id = v.id
          and d.lifecycle_status not in ('faulty','decommissioned'))
        and not exists(select 1 from installation_device_assignments a join installation_orders j on j.id = a.order_id
          where a.vehicle_id = v.id and j.tenant_id = v.tenant_id and j.status not in ('cancelled','completed'))
        and not ${vehiclePapersPendingSql('v')}
        ${ids ? 'and v.id in (?)' : ''} order by v.plate_number, v.id`, ids ? [tenantId, ids] : [tenantId]);
  }
}
