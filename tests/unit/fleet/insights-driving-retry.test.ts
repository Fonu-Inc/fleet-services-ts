import { beforeEach, describe, expect, it, vi } from "vitest";
import axios from "axios";
import { InsightsHistoryUseCase } from "../../../apps/fleet/src/contexts/fleet/reports/application/insights-history.use-case";
import {
  type DailyDrivingRows,
  HttpDailyDrivingReader,
} from "../../../apps/fleet/src/contexts/fleet/reports/infrastructure/http-daily-driving.reader";

vi.mock("axios", () => ({ default: { get: vi.fn() } }));

const SECRET = "shared-platform-secret";

function buildReader() {
  const config = {
    overview: { trackingServiceUrl: "http://tracking:3004" },
    auth: { jwtSecret: SECRET },
    identity: { legacySecret: SECRET, serviceTokenDir: "/nonexistent", serviceAuthDevSecret: "" },
  };
  return new HttpDailyDrivingReader(config as never);
}

const row = { vehicle_id: "v1", date: "2026-12-16", distance_km: 12, driving_minutes: 30, idle_minutes: 5, trips: 2, night_trips: 0 };

describe("HttpDailyDrivingReader", () => {
  beforeEach(() => vi.mocked(axios.get).mockReset());

  it("returns rows without the incomplete flag when tracking answers", async () => {
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { data: [row] } });
    const rows = await buildReader().read("t1", ["v1"], 1);
    expect(rows).toMatchObject([{ vehicleId: "v1", trips: 2 }]);
    expect(rows.incomplete).toBeUndefined();
  });

  it("flags a 503 or a thrown request as incomplete and still returns an array", async () => {
    vi.mocked(axios.get).mockResolvedValueOnce({ status: 503, data: { error: "telemetry query is not configured" } });
    const refused = await buildReader().read("t1", ["v1"], 1);
    expect([...refused]).toEqual([]);
    expect(refused.incomplete).toBe(true);

    vi.mocked(axios.get).mockRejectedValueOnce(new Error("socket hang up"));
    expect((await buildReader().read("t1", ["v1"], 1)).incomplete).toBe(true);
  });
});

describe("InsightsHistoryUseCase driving snapshot", () => {
  it("does not keep a snapshot whose driving read failed", async () => {
    const failed: DailyDrivingRows = Object.assign([], { incomplete: true as const });
    const read = vi.fn()
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce([{ vehicleId: "v1", date: "2026-12-16", distanceKm: 12, drivingMinutes: 30, idleMinutes: 5, trips: 2, nightTrips: 0 }]);
    const deps = [
      { findAll: async () => [{ id: "v1", plateNumber: "LAG-1" }] },
      { findAll: async () => [] },
      { findAll: async () => [] },
      { read },
      { dailyCounts: async () => [] },
    ];
    const useCase = new InsightsHistoryUseCase(...(deps as unknown as ConstructorParameters<typeof InsightsHistoryUseCase>));

    expect(await useCase.forVehicles("t1", 1, null)).toEqual([{ id: "v1", name: "LAG-1", history: null }]);
    const [vehicle] = await useCase.forVehicles("t1", 1, null);
    expect(vehicle.history).toMatchObject([{ date: "2026-12-16", trips: 2 }]);
    await useCase.forVehicles("t1", 1, null);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
