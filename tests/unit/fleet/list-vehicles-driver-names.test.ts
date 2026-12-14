import { describe, expect, it, vi } from "vitest";
import { CreateVehicleUseCase } from "../../../apps/fleet/src/contexts/fleet/vehicles/application/use-cases/create-vehicle.use-case";
import { Vehicle } from "../../../apps/fleet/src/contexts/fleet/vehicles/domain/entities/vehicle.entity";
import { ListVehiclesUseCase } from "../../../apps/fleet/src/contexts/fleet/vehicles/application/use-cases/list-vehicles.use-case";
import { InMemoryVehicleRepository } from "../../../apps/fleet/src/contexts/fleet/vehicles/infrastructure/repositories/in-memory-vehicle.repository";

let counter = 0;
const runtime = { generateId: () => `veh-${++counter}`, getDefaultTenantId: () => "t1" } as never;

describe("ListVehiclesUseCase driver names", () => {
  it("loads every assigned driver in one lookup", async () => {
    const vehicles = new InMemoryVehicleRepository();
    const create = new CreateVehicleUseCase(vehicles, runtime, { assertRoomFor: async () => {} } as never);
    for (const [plate, driverId] of [["A-1", "d1"], ["A-2", "d2"], ["A-3", null]] as const) {
      const vehicle = await create.execute({ plateNumber: plate, model: "T", tenantId: "t1" });
      if (driverId) await vehicles.save((await vehicles.findById(vehicle.id, "t1"))!.assignDriver(driverId));
    }
    const drivers = {
      findById: vi.fn(),
      findByIds: vi.fn(async (ids: string[]) => ids.map((id) => ({ id, name: `Driver ${id}` }))),
    };

    const list = await new ListVehiclesUseCase(vehicles, drivers as never).execute({ tenantId: "t1" });

    expect(drivers.findById).not.toHaveBeenCalled();
    expect(drivers.findByIds).toHaveBeenCalledTimes(1);
    expect(list.map((v) => v.assignedDriverName).sort()).toEqual(["Driver d1", "Driver d2", null]);
  });
});

describe("ListVehiclesUseCase pages", () => {
  it("returns one page with the total that matches the filters", async () => {
    const vehicles = new InMemoryVehicleRepository();
    const create = new CreateVehicleUseCase(vehicles, runtime, { assertRoomFor: async () => {} } as never);
    for (const plate of ["P-1", "P-2", "P-3", "P-4", "P-5"]) {
      await create.execute({ plateNumber: plate, model: "T", tenantId: "t1" });
    }
    const drivers = { findByIds: vi.fn(async () => []) };

    const page = await new ListVehiclesUseCase(vehicles, drivers as never).executePage({ tenantId: "t1" }, 2, 2);

    expect(page.items.map((v) => v.plateNumber)).toEqual(["P-3", "P-4"]);
    expect(page.meta).toEqual({ total: 5, page: 2, limit: 2, totalPages: 3 });
  });
});

describe("ListVehiclesUseCase status counts", () => {
  it("counts each status for the tenant, and only an owner operator's own when scoped", async () => {
    const vehicles = new InMemoryVehicleRepository();
    const rows = [
      ["v1", "active", null], ["v2", "active", "op-1"], ["v3", "maintenance", "op-1"],
      ["v4", "inactive", null], ["v5", "decommissioned", null], ["v6", "active", null],
    ] as const;
    for (const [id, status, ownerOperatorId] of rows) {
      await vehicles.save(Vehicle.create({
        id, plateNumber: `P-${id}`, vin: null, make: null, model: "T", year: null, type: null, capacity: null, tenantId: "t1", status, assignedDriverId: null, ownerOperatorId, gpsDevice: null,
      }));
    }
    await vehicles.save(Vehicle.create({
      id: "other", plateNumber: "P-other", vin: null, make: null, model: "T", year: null, type: null, capacity: null, tenantId: "t2", status: "active", assignedDriverId: null, ownerOperatorId: null, gpsDevice: null,
    }));
    const useCase = new ListVehiclesUseCase(vehicles, {} as never);

    expect(await useCase.countByStatus("t1")).toEqual({ total: 6, active: 3, inactive: 1, maintenance: 1, decommissioned: 1 });
    expect(await useCase.countByStatus("t1", "op-1")).toEqual({ total: 2, active: 1, inactive: 0, maintenance: 1, decommissioned: 0 });
  });
});
