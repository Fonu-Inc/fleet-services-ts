import { randomUUID } from 'node:crypto';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import type { DeviceStockWaitlistRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository';

type Run = (sql: string, params?: unknown[]) => Promise<unknown>;

/** Seeds a held offer as approvals and the old waitlist left them before orders became pay first: the oldest free units of the model. */
export async function legacyHeldOffer(run: Run, repo: DeviceStockWaitlistRepository, requestId: string,
  { initial = false, reference = null as string | null } = {}) {
  const r = await repo.row(requestId);
  const units = await run(`update fleet_devices set hold_cause='stock_offer',held_at=now() where id in (select id from fleet_devices
    where tenant_id=? and hold_cause is null and vehicle_id is null and lifecycle_status not in ('faulty','suspended','decommissioned')
    and manufacturer=? and model=? order by created_at,id limit ?) returning id`, [SYSTEM_TENANT_ID, r.manufacturer, r.model, r.waiting]) as { id: string }[];
  const offer = randomUUID();
  await run("insert into device_stock_offers(id,request_id,quantity,initial_checkout,state,initial_payment_reference) values(?,?,?,?,'held',?)",
    [offer, requestId, units.length, initial, reference]);
  await run("insert into device_stock_offer_units(offer_id,device_id,state) select ?,jsonb_array_elements_text(?::jsonb),'held'",
    [offer, JSON.stringify(units.map(u => u.id))]);
  if (!initial) await run("insert into device_stock_email(id,request_id,offer_id,kind) values(?,?,?,'offer')", ['offer:' + offer, requestId, offer]);
  return offer;
}
