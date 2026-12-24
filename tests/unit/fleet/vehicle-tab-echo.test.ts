import { describe, expect, it, vi } from "vitest";
import { VehiclesController } from "../../../apps/fleet/src/vehicles.controller";

const VEHICLES = [{ id: "v1", plateNumber: "ABC-123" }];
const LISTED = [{ id: "v1", plateNumber: "ABC-123", fuelLevelPercent: null, odometerKm: null }];
const positions = { findByVehicleIds: vi.fn(async () => new Map()) };

function controllerWith(listVehicles: { find: (...args: unknown[]) => Promise<unknown>; withDriverNames: (vehicles: never) => Promise<unknown> }): VehiclesController {
  const rest = Array.from({ length: 19 }, () => ({}));
  return Object.assign(Reflect.construct(VehiclesController, [{}, {}, positions, listVehicles, ...rest]), { positions });
}

const req = { user: { tenantId: "tenant-a", userId: "u1", role: "OWNER_OPERATOR" } } as never;

describe("vehicles list tab echo", () => {
  it("echoes tab on the default vehicles response", async () => {
    const controller = controllerWith({ find: vi.fn(async () => VEHICLES), withDriverNames: async (vehicles) => vehicles });

    const result = (await controller.listVehicles({} as never, req)) as unknown as Record<string, unknown>;

    expect(result).toEqual({ status: true, message: "success", tab: "vehicles", data: LISTED });
  });

  it("echoes vehicles when an unknown tab falls back", async () => {
    const controller = controllerWith({ find: vi.fn(async () => VEHICLES), withDriverNames: async (vehicles) => vehicles });

    const result = (await controller.listVehicles({} as never, req, "fule")) as unknown as Record<string, unknown>;

    expect(result.tab).toBe("vehicles");
    expect(result.data).toEqual(LISTED);
  });
});
