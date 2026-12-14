import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { FLEET_STOCK_PORT, type FleetStockPort } from '../../domain/fleet-stock.port';
import { DeviceStockWaitlistRepository, type StockTx, type WaitlistRow } from './device-stock-waitlist.repository';

/** Moves paid units from platform stock to the tenant, automatically or by staff. */
@Injectable()
export class DeviceStockAssignmentRepository {
  constructor(
    @Inject(DeviceStockWaitlistRepository) private readonly stock: DeviceStockWaitlistRepository,
    @Inject(FLEET_STOCK_PORT) private readonly fleet: FleetStockPort,
  ) {}

  async pendingAutomaticAssignments() {
    const entries = await (await this.stock.em()).execute<{ request_id: string }[]>(`
      select o.request_id from device_stock_offers o join device_stock_offer_units u on u.offer_id=o.id
      where o.state='paid' and u.state='paid' and u.auto_assignment_failed_at is null
      group by o.request_id order by min(o.paid_at),o.request_id limit 100`);
    return entries.map(entry => entry.request_id);
  }

  async autoAssign(id: string) {
    return this.stock.atomic(async tx => {
      const row = await this.stock.row(id, tx);
      const pending = await tx.execute<{ device_id: string }[]>(`
        select u.device_id from device_stock_offers o join device_stock_offer_units u on u.offer_id=o.id
        where o.request_id=? and o.state='paid' and u.state='paid' and u.auto_assignment_failed_at is null
        order by u.device_id`, [id]);
      if (!pending.length) return { tenantId: row.tenant_id, moved: [], failed: 0 };
      let moved: string[] = [];
      if (row.tenant_id !== SYSTEM_TENANT_ID) {
        // The savepoint keeps the fallback while discarding the failed transfer's writes.
        try {
          moved = await tx.transactional(savepoint => this.movePaidUnits(row, pending.map(unit => unit.device_id), null, savepoint));
        } catch (error) {
          // Integrity failures (23xxx) go to staff; anything else stays pending for the next tick.
          if (typeof error !== 'object' || error === null || !('code' in error) || !String(error.code).startsWith('23')) throw error;
        }
      }
      const movedIds = new Set(moved);
      const failed = pending.filter(unit => !movedIds.has(unit.device_id)).map(unit => unit.device_id);
      if (failed.length) await tx.execute(`
        update device_stock_offer_units u set auto_assignment_failed_at=now()
        from device_stock_offers o where u.offer_id=o.id and o.request_id=? and o.state='paid'
          and u.state='paid' and u.auto_assignment_failed_at is null
          and u.device_id in (select jsonb_array_elements_text(?::jsonb))`, [id, JSON.stringify(failed)]);
      return { tenantId: row.tenant_id, moved, failed: failed.length };
    });
  }

  async assign(id: string, devices: string[], actorId: string) {
    return this.stock.atomic(async tx => {
      const row = await this.stock.row(id, tx);
      if (!actorId || row.tenant_id === SYSTEM_TENANT_ID) throw new ConflictException('These paid devices cannot be assigned to this tenant');
      const moved = await this.movePaidUnits(row, devices, actorId, tx);
      if (moved.length !== devices.length) throw new ConflictException('Only eligible paid units whose automatic assignment failed can be assigned manually');
      return row.tenant_id;
    });
  }

  private async movePaidUnits(row: WaitlistRow, devices: string[], actorId: string | null, tx: StockTx) {
    // A unit already with the tenant was moved by an earlier attempt whose offer update rolled back.
    const eligible = await tx.execute<{ id: string }[]>(`select d.id from fleet_devices d
      join device_stock_offer_units u on u.device_id=d.id join device_stock_offers o on o.id=u.offer_id
      where d.id in (select jsonb_array_elements_text(?::jsonb)) and o.request_id=? and o.state='paid' and u.state='paid'
      and ((u.auto_assignment_failed_at is not null)=?)
      and lower(trim(d.manufacturer))=lower(trim(?)) and lower(trim(d.model))=lower(trim(?))
      and (d.tenant_id=? or (d.tenant_id=? and d.hold_cause='stock_offer' and d.vehicle_id is null
        and d.lifecycle_status not in ('faulty','suspended','decommissioned')))`,
      [JSON.stringify(devices), row.id, actorId !== null, row.manufacturer, row.model, row.tenant_id, SYSTEM_TENANT_ID]);
    if (actorId !== null && eligible.length !== devices.length) return [];
    const ids = await this.fleet.transferUnits(row.tenant_id, eligible.map(device => device.id));
    if (ids.length) await tx.execute(`update device_stock_offer_units u set state='assigned',assigned_at=now(),assigned_by=?
      from device_stock_offers o where u.offer_id=o.id and o.request_id=? and o.state='paid'
        and u.device_id in (select jsonb_array_elements_text(?::jsonb)) and u.state='paid'`, [actorId ?? SYSTEM_TENANT_ID, row.id, JSON.stringify(ids)]);
    return ids;
  }
}
