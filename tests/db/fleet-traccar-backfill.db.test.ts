import { randomUUID } from "node:crypto";
import { MikroORM } from "@mikro-orm/postgresql";
import { slowQueryLogger } from "@shared/db";
import { Logger } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RetryTraccarRegistrationsUseCase } from "../../apps/fleet/src/contexts/fleet/devices/application/use-cases/retry-traccar-registrations.use-case";
import { MikroDeviceRepository } from "../../apps/fleet/src/contexts/fleet/devices/infrastructure/repositories/mikro-device.repository";
import { DeviceRecord, DeviceRecordSchema, getFleetOrm } from "../../apps/fleet/src/contexts/fleet/shared/infrastructure/persistence/fleet-orm";
import { dbEnabled, getConfig } from "./helper";

// This suite exercises the real device table mapping and repository SQL. Its
// isolated schema needs no PostGIS or unrelated Fleet migrations.
vi.mock("../../apps/fleet/src/contexts/fleet/shared/infrastructure/persistence/fleet-orm", async (original) => ({
  ...await original<Record<string, unknown>>(), getFleetOrm: vi.fn(),
}));

describe.skipIf(!dbEnabled)("Traccar startup backfill on PostgreSQL", () => {
  let orm: MikroORM;
  const schema = "traccar_backfill_" + randomUUID().replace(/-/g, "");
  const stockId = "backfill-stock";
  const assignedId = "backfill-assigned";
  let repo: MikroDeviceRepository;

  beforeAll(async () => {
    const db = getConfig();
    orm = await MikroORM.init({
      ...db, schema, entities: [DeviceRecordSchema], loggerFactory: slowQueryLogger("fleet", "25"),
    });
    await orm.schema.createSchema({ schema });
    vi.mocked(getFleetOrm).mockResolvedValue(orm);
    repo = new MikroDeviceRepository({ db } as never);
  });

  afterAll(async () => {
    if (orm) {
      await orm.em.getConnection().execute(`drop schema if exists "${schema}" cascade`);
      await orm.close();
    }
  });

  it("registers both pending and legacy null rows, keeping concurrent changes to the stock owner", async () => {
    const cases = [
      [stockId, "860693000111222", "stock", "pending"],
      [assignedId, "860693000111223", "customer", null],
      ["backfill-decommissioned", "860693000111224", "stock", "pending"],
    ] as const;
    const em = orm.em.fork();
    for (const [id, imei, tenantId, provisionStatus] of cases) {
      await em.insert(DeviceRecord, {
        id, imei, tenantId, provisionStatus, manufacturer: "TrackerKing", model: "EC33B", firmwareVersion: "1",
        status: "active", lifecycleStatus: id === "backfill-decommissioned" ? "decommissioned" : "assignable",
        provisionAttempts: 0, createdAt: new Date(), updatedAt: new Date(),
      });
    }
    const register = vi.fn(async ({ imei }) => {
      if (imei === cases[0][1]) await em.nativeUpdate(DeviceRecord, { id: stockId }, { tenantId: "new-customer" });
      return { traccarDeviceId: "tc-" + imei };
    });
    const worker = new RetryTraccarRegistrationsUseCase(repo, { register, deregister: async () => {} });
    expect(await worker.execute()).toEqual({ retried: 2, registered: 2, failed: 0 });
    expect((await repo.findById(stockId, "new-customer"))?.toPrimitives()).toMatchObject({
      provisionStatus: "registered", lastSeen: null, traccarDeviceId: "tc-" + cases[0][1],
    });
    expect((await repo.findById(assignedId, "customer"))?.provisionStatus).toBe("registered");
    expect(await worker.execute()).toEqual({ retried: 0, registered: 0, failed: 0 });
    expect(register).toHaveBeenCalledTimes(2);
  });

  it("logs a slow statement without its parameter or raw literal values", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    try {
      await orm.em.getConnection().execute("select pg_sleep(0.04), ?::text, 'private raw value'", ["private bound value"]);
      const log = warn.mock.calls.map(([message]) => String(message)).find((message) => message.startsWith("db_slow_query"));
      expect(log).toContain('"query":"select pg_sleep(?), ?::text, ?"');
      expect(log).not.toContain("private");
    } finally {
      warn.mockRestore();
    }
  });
});
