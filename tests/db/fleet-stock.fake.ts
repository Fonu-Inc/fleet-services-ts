import { randomUUID } from "node:crypto";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import type { FleetStockPort, StockUnit } from "@auth/device-stock/domain/fleet-stock.port";

type Run = (sql: string, params?: unknown[]) => Promise<unknown>;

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
  };
}
