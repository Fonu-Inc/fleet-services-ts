import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import { ApplicationDeviceAllocationLedger } from "@auth/onboarding/infrastructure/persistence/application-device-allocation.ledger";
import { OnboardingDeviceInventoryService } from "@auth/onboarding/application/services/onboarding-device-inventory.service";
import type { FleetDeviceCountsPort } from "@auth/onboarding/domain/ports/fleet-device-counts.port";
import { freePlatformStockSql } from "@auth/device-stock/infrastructure/persistence/free-platform-stock.sql";
import { dbEnabled, getConfig, getOrm, uniqueId } from "./helper";

describe.skipIf(!dbEnabled)("device stock and onboarding waitlist (db)", () => {
  let auth: Awaited<ReturnType<typeof getOrm>>;
  let inventory: OnboardingDeviceInventoryService;
  let ledger: ApplicationDeviceAllocationLedger;

  beforeAll(async () => {
    auth = await getOrm();
    // The auth service shares this table with Fleet. Exercise the real SQL
    // against its inventory columns without requiring PostGIS for this slice.
    await auth.em.getConnection().execute(
      `create table if not exists fleet_devices (
        id varchar(64) primary key, imei varchar(64) not null unique,
        manufacturer varchar(128), model varchar(128), firmware_version varchar(64),
        tenant_id varchar(64) not null, status varchar(32), lifecycle_status varchar(32),
        vehicle_id varchar(64), hold_cause varchar(16), held_at timestamptz, assigned_at timestamptz,
        created_at timestamptz default now(), updated_at timestamptz default now()
      )`,
    );
    const config = { db: getConfig(), persistence: { backend: "mikro-orm" } } as never;
    ledger = new ApplicationDeviceAllocationLedger(config);
    inventory = new OnboardingDeviceInventoryService(config, sqlFleetDeviceCounts(), ledger);
  });

  // Stands in for fleet's internal device-count endpoints against the test table.
  function sqlFleetDeviceCounts(): FleetDeviceCountsPort {
    const count = async (sql: string, params: unknown[]) =>
      Number((await auth.em.getConnection().execute<{ count: number }[]>(sql, params))[0]?.count ?? 0);
    return {
      async freePlatformStock(model) {
        const filters = [freePlatformStockSql()];
        const params: unknown[] = [SYSTEM_TENANT_ID];
        if (model?.manufacturer) { filters.push("lower(trim(manufacturer)) = lower(trim(?))"); params.push(model.manufacturer); }
        if (model?.model) { filters.push("lower(trim(model)) = lower(trim(?))"); params.push(model.model); }
        return count(`select count(*)::int as count from fleet_devices where ${filters.join(" and ")}`, params);
      },
      async tenantCounts(tenantId) {
        return {
          usable: await count(`select count(*)::int as count from fleet_devices where tenant_id = ? and hold_cause is null
            and lifecycle_status not in ('faulty', 'suspended', 'decommissioned')`, [tenantId]),
          held: await count("select count(*)::int as count from fleet_devices where tenant_id = ? and lifecycle_status <> 'decommissioned'", [tenantId]),
        };
      },
    };
  }

  afterAll(async () => {
    await auth?.close();
  });

  async function device(tenantId: string, model: string, lifecycle = "registered", holdCause: string | null = null) {
    const id = randomUUID();
    const imei = String(BigInt(`0x${id.replaceAll("-", "")}`) % 1_000_000_000_000_000n).padStart(15, "0");
    await auth.em.getConnection().execute(
      `insert into fleet_devices (id, imei, manufacturer, model, firmware_version, tenant_id, status, lifecycle_status, hold_cause)
       values (?, ?, 'TrackerKing', ?, '1', ?, 'active', ?, ?)`,
      [id, imei, model, tenantId, lifecycle, holdCause],
    );
  }

  it("excludes unavailable units and keeps later assignments out of the initial checkout", async () => {
    const applicationId = uniqueId("app");
    const tenant = uniqueId("tenant");
    const model = uniqueId("EC33B");
    await device(SYSTEM_TENANT_ID, model);
    await device(SYSTEM_TENANT_ID, model, "faulty");
    await device(SYSTEM_TENANT_ID, model, "registered", "manual");
    await device(tenant, model);
    expect(await inventory.availability({ manufacturer: "trackerking", model })).toEqual({
      tracked: true, availableQuantity: 1,
    });

    await ledger.record(applicationId, tenant, 5, 4, 1);
    expect(await inventory.checkoutQuantity(tenant, 5, applicationId)).toBe(1);
    await device(tenant, model);
    await ledger.markStockNotified(applicationId, 1);
    await ledger.record(applicationId, tenant, 5, 3, 2);
    expect(await inventory.checkoutQuantity(tenant, 5, applicationId)).toBe(1);
    expect(await ledger.listOwed(1000)).toContainEqual({
      applicationId, tenantId: tenant, owed: 3, notifiedQuantity: 1,
    });
  });
});
