import { randomUUID } from "node:crypto";
import { freePlatformStockSql } from "@shared/devices";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import type { FleetStockPort, StockUnit } from "@auth/device-stock/domain/fleet-stock.port";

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
    async holdUnits(manufacturer, model, quantity) {
      return ids(await run(`with candidate as (
        select d.id from fleet_devices d where ${freePlatformStockSql("d")}
        and lower(trim(d.manufacturer))=lower(trim(?)) and lower(trim(d.model))=lower(trim(?))
        order by d.created_at,d.id limit ? for update skip locked
      ) update fleet_devices d set hold_cause='stock_offer',held_at=now(),updated_at=now()
        from candidate where d.id=candidate.id returning d.id`, [SYSTEM_TENANT_ID, manufacturer, model, quantity]));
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
  };
}
