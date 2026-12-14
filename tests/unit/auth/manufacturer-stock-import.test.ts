import { describe, expect, it, vi } from "vitest";
import { isLuhnValid } from "@shared/devices";
import { ManufacturerStockImportService } from "@auth/device-stock/application/services/manufacturer-stock-import.service";
import { ManufacturerStockImportRepository } from "@auth/device-stock/infrastructure/persistence/manufacturer-stock-import.repository";

const imei = (body: string) => {
  for (let check = 0; check < 10; check += 1) if (isLuhnValid(`${body}${check}`)) return `${body}${check}`;
  throw new Error("unreachable");
};
const units = [imei("35693803564380"), imei("35693803564381")];
const csv = [
  "manufacturer,model,protocol_type,default_port,supports_obd,supports_fuel,supports_sos,status,config_instructions,initial_stock_quantity,imei",
  ...units.map((u) => `TrackerKing,EC33,tcp,5001,true,false,false,supported,,2,${u}`),
].join("\n");

function harness(importUnits: (rows: unknown[]) => Promise<{ created: number; skippedExisting: number; rejectedTotal: number }>) {
  const calls: string[] = [];
  const tx = {
    getConnection: () => ({ execute: async () => [{ exists: true }] }),
    execute: async () => [],
  };
  const stock = {
    atomic: async (fn: (t: typeof tx) => unknown) => fn(tx),
    allocate: vi.fn(async () => { calls.push("allocate"); }),
  };
  const fleet = { importUnits: vi.fn(async (rows: unknown[]) => { calls.push("import"); return importUnits(rows); }) };
  const catalog = { save: vi.fn(async () => { calls.push("model"); }), deleteById: vi.fn(async () => undefined) };
  const service = new ManufacturerStockImportService(stock as never, fleet as never, catalog as never, new ManufacturerStockImportRepository());
  return { service, calls, stock, fleet, catalog };
}

describe("manufacturer stock import through fleet", () => {
  it("creates the model, imports the units through fleet, then allocates", async () => {
    const { service, calls, fleet } = harness(async (rows) => ({ created: rows.length, skippedExisting: 0, rejectedTotal: 0 }));
    const { fingerprint } = await service.preview(csv);

    const result = await service.commit(csv, fingerprint, "staff-1");

    expect(calls).toEqual(["model", "import", "allocate"]);
    expect(fleet.importUnits).toHaveBeenCalledWith(units.map((u) => ({ imei: u, manufacturer: "TrackerKing", model: "EC33" })));
    expect(result).toMatchObject([{ mode: "new", added: 2, held: 0 }]);
  });

  it("does not allocate and removes the new model when fleet imports nothing", async () => {
    const { service, calls, catalog } = harness(async () => { throw new Error("fleet down"); });
    const { fingerprint } = await service.preview(csv);

    await expect(service.commit(csv, fingerprint, "staff-1")).rejects.toThrow("fleet down");

    expect(calls).toEqual(["model", "import"]);
    expect(catalog.deleteById).toHaveBeenCalledWith((catalog.save.mock.calls[0] as unknown as [{ id: string }])[0].id);
  });

  it("refuses an IMEI that fails the check digit before anything is written", async () => {
    const bad = csv.replace(units[1], `${units[1].slice(0, 14)}${(Number(units[1][14]) + 1) % 10}`);
    const { service } = harness(async (rows) => ({ created: rows.length, skippedExisting: 0, rejectedTotal: 0 }));

    expect(await service.preview(bad)).toMatchObject({ canUpload: false, issues: [{ reason: "IMEI fails the check-digit test" }] });
  });
});
