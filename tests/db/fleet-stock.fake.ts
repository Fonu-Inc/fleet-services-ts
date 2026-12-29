import { randomUUID } from "node:crypto";
import { freePlatformStockSql } from "@auth/device-stock/infrastructure/persistence/free-platform-stock.sql";
import { reviewDeviceRequestStock } from "@auth/device-stock/infrastructure/persistence/device-request-stock.sql";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import type { FleetStockPort, StockUnit } from "@auth/device-stock/domain/fleet-stock.port";
import type { FleetSetupRequestPort } from "@auth/device-stock/domain/fleet-setup-request.port";
import type { InstallationFleet } from "@auth/installation/domain/ports/installation-fleet.port";
import { FleetSyncRetries } from "@auth/fleet-sync/infrastructure/fleet-sync-retries";
import type { DeviceStockPort } from "../../apps/fleet/src/contexts/fleet/device-setup-requests/domain/ports/device-stock.port";

type Run = (sql: string, params?: unknown[]) => Promise<unknown>;
const ids = (rows: unknown) => (rows as Array<{ id: string }>).map((row) => row.id);

/** Stands in for fleet's internal stock endpoints against the test database. */
export function sqlFleetStock(run: Run): FleetStockPort {
  return {
    async importUnits(units: StockUnit[]) {
      const rows = units.map((u) => ({ ...u, id: randomUUID() }));
      const inserted = (await run(`insert into fleet_devices (id,imei,manufacturer,model,firmware_version,tenant_id,status,lifecycle_status)
        select v.id,v.imei,v.manufacturer,v.model,'1.0.0',?,'active','assignable'
        from jsonb_to_recordset(?::jsonb) v(id text,imei text,manufacturer text,model text)
        on conflict do nothing returning id`, [SYSTEM_TENANT_ID, JSON.stringify(rows)])) as unknown[];
      return { created: inserted.length, skippedExisting: units.length - inserted.length, rejectedTotal: 0 };
    },
    async holdUnits(manufacturer, model, quantity, imeis) {
      return ids(await run(`with candidate as (
        select d.id from fleet_devices d where ${freePlatformStockSql("d")}
        and lower(trim(d.manufacturer))=lower(trim(?)) and lower(trim(d.model))=lower(trim(?))
        and (?::jsonb is null or d.imei in (select jsonb_array_elements_text(?::jsonb)))
        order by d.created_at,d.id limit ? for update skip locked
      ) update fleet_devices d set hold_cause='stock_offer',held_at=now(),updated_at=now()
        from candidate where d.id=candidate.id returning d.id`,
      [SYSTEM_TENANT_ID, manufacturer, model, imeis ? JSON.stringify(imeis) : null, imeis ? JSON.stringify(imeis) : null, quantity]));
    },
    async releaseUnits(deviceIds) {
      if (deviceIds.length) await run(`update fleet_devices set hold_cause=null,held_at=null,updated_at=now()
        where id in (select jsonb_array_elements_text(?::jsonb)) and tenant_id=? and hold_cause='stock_offer'`, [JSON.stringify(deviceIds), SYSTEM_TENANT_ID]);
    },
    async transferUnits(tenantId, deviceIds) {
      const moved: string[] = [];
      for (const id of deviceIds) {
        try {
          moved.push(...ids(await run(`update fleet_devices set tenant_id=?,hold_cause=null,held_at=null,assigned_at=coalesce(assigned_at,now()),
            updated_at=now(),status='assigned',lifecycle_status='assignable'
            where id=? and (tenant_id=? or (tenant_id=? and hold_cause='stock_offer' and vehicle_id is null
              and lifecycle_status not in ('faulty','suspended','decommissioned'))) returning id`, [tenantId, id, tenantId, SYSTEM_TENANT_ID])));
        } catch (error) {
          // Fleet reports a unit it could not move as not moved.
          if (!String((error as { code?: unknown }).code ?? "").startsWith("23")) throw error;
        }
      }
      return moved;
    },
    async returnUnits(tenantId, deviceIds) {
      return ids(await run(`update fleet_devices set tenant_id=?,status='active',assigned_at=null,updated_at=now()
        where id in (select jsonb_array_elements_text(?::jsonb)) and tenant_id=? and vehicle_id is null returning id`,
      [SYSTEM_TENANT_ID, JSON.stringify(deviceIds), tenantId]));
    },
  };
}

/** Stands in for fleet's internal setup request status endpoints against the test database. */
export function sqlFleetSetupRequests(run: Run): FleetSetupRequestPort & Pick<InstallationFleet, "advanceSetupRequest"> {
  const step = (status: string, from: string[], set = "") => (id: string, tenantId: string, note: string | null, params: unknown[] = []) =>
    run(`update fleet_device_setup_requests set status=?${set},updated_at=now(),
      timeline=coalesce(timeline,'[]'::jsonb)||jsonb_build_array(jsonb_build_object('status',?::text,'at',now(),'note',?::text))
      where id=? and tenant_id=? and status in (select jsonb_array_elements_text(?::jsonb))`,
    [status, ...params, status, note, id, tenantId, JSON.stringify(from)]);
  const start = step("installation_in_progress", ["ready_for_installation"]);
  const assign = step("installation_in_progress", ["ready_for_installation"], ",assigned_to=?");
  const complete = step("completed", ["ready_for_installation", "installation_in_progress"]);
  const port = {
    async decide(r: { id: string; tenantId: string }, d: Parameters<FleetSetupRequestPort["decide"]>[1]) {
      await run(`update fleet_device_setup_requests set status=?,decided_by=?,decided_at=now(),decision_reason=?,charges=?::jsonb,updated_at=now(),
        timeline=coalesce(timeline,'[]'::jsonb)||jsonb_build_array(jsonb_build_object('status',?::text,'at',now(),'note',?::text))
        where id=? and tenant_id=? and status='under_review'`,
      [d.status, d.decidedBy, d.reason, JSON.stringify(d.charges), d.status, d.note, r.id, r.tenantId]);
    },
    async startInstallation(r: { id: string; tenantId: string }, installerId: string | null, note: string | null) {
      if (installerId) await assign(r.id, r.tenantId, note, [installerId]);
      else await start(r.id, r.tenantId, note);
    },
    async recordPaidOrder() {},
    async confirmPayment(r: { id: string; tenantId: string }, note: string) {
      await step("ready_for_installation", ["awaiting_payment", "completed"])(r.id, r.tenantId, note);
    },
    async completeInstallation(r: { id: string; tenantId: string }, note: string | null) {
      await complete(r.id, r.tenantId, note);
    },
    async advanceSetupRequest(tenantId: string, requestId: string, s: string, note: string) {
      if (s === "completed") await complete(requestId, tenantId, note);
      else await start(requestId, tenantId, note);
    },
  };
  return port;
}

/** Stands in for auth's internal device-stock endpoints against the test database. */
export function sqlAuthDeviceStock(run: Run): DeviceStockPort {
  return {
    async reviewStock(input) {
      return reviewDeviceRequestStock({ execute: run }, SYSTEM_TENANT_ID, input);
    },
    async recordReview(r) {
      await run(`insert into device_setup_stock_reviews(request_id,model_id,reviewed_mix,wait_for_remainder) values (?,?,?::jsonb,?)
        on conflict (request_id) do update set model_id=excluded.model_id,reviewed_mix=excluded.reviewed_mix,wait_for_remainder=excluded.wait_for_remainder`,
      [r.requestId, r.modelId, JSON.stringify(r.mix), r.waitForRemainder]);
    },
    async isStockManaged(requestId) {
      return ((await run("select id from device_stock_waitlist where id=?", [requestId])) as unknown[]).length > 0;
    },
  };
}

/** The real retry queue over the fakes, so after-commit calls reach the test database. */
export function fleetSync(config: unknown, stock: FleetStockPort, setupRequests: FleetSetupRequestPort & Pick<InstallationFleet, "advanceSetupRequest">) {
  return new FleetSyncRetries(config as never, stock, setupRequests, setupRequests as never);
}
