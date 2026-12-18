import { describe, expect, it, vi } from "vitest";
import { OverviewUseCase } from "../../../apps/fleet/src/contexts/fleet/reports/application/overview.use-case";
import { Vehicle } from "../../../apps/fleet/src/contexts/fleet/vehicles/domain/entities/vehicle.entity";
import { Driver } from "../../../apps/fleet/src/contexts/fleet/drivers/domain/entities/driver.entity";
import type {
  DispatchActiveJobsMap,
  DispatchJob,
} from "../../../apps/fleet/src/contexts/fleet/dispatch/domain/ports/dispatch-jobs-reader.port";
import type { AuditEntry } from "../../../apps/fleet/src/audit-log.service";
import { Alert } from "../../../apps/fleet/src/contexts/fleet/alerts/domain/alert.entity";

const NOW = "2026-11-22T12:00:00.000Z";

function makeVehicle(
  id: string,
  values: {
    status?: string;
    assignedDriverId?: string | null;
    ownerOperatorId?: string | null;
    createdAt?: string;
  } = {},
) {
  return Vehicle.create({
    id,
    plateNumber: `LAG-${id}`,
    vin: null,
    model: "Actros",
    make: "Mercedes-Benz",
    year: null,
    type: null,
    capacity: null,
    tenantId: "t1",
    status: (values.status ?? "active") as never,
    assignedDriverId: values.assignedDriverId ?? null,
    ownerOperatorId: values.ownerOperatorId ?? "op-1",
    gpsDevice: null,
    createdAt: values.createdAt ?? NOW,
  });
}

function makeDriver(id: string, assignedVehicleId: string | null = null, status = "active") {
  return Driver.create({
    id,
    name: `Driver ${id}`,
    phone: "+2348000000000",
    licenseNumber: `L-${id}`,
    tenantId: "t1",
    status: status as never,
    assignedVehicleId,
    contactChannels: { whatsappNumber: null, smsNumber: null, voiceNumber: null },
    updatedAt: NOW,
  });
}

function makeJob(values: Partial<DispatchJob> & { id: string }): DispatchJob {
  return {
    reference: `JOB-${values.id}`,
    status: "in_progress",
    assignedVehicleId: null,
    assignedDriverId: null,
    amountNgn: 0,
    createdAt: NOW,
    updatedAt: NOW,
    pickupAddress: "Apapa Port, Lagos",
    dropoffAddress: "Sango Industrial Estate, Ogun",
    deadline: null,
    punctuality: null,
    ...values,
  } as DispatchJob;
}

function makeAuditEntry(values: Partial<AuditEntry> & { id: string; entityType: AuditEntry["entityType"]; entityId: string; action: string }): AuditEntry {
  return {
    tenantId: "t1",
    actorId: "user-1",
    metadata: {},
    occurredAt: NOW,
    ...values,
  };
}

const EMPTY_MAP: DispatchActiveJobsMap = {
  jobs: [],
  counts: { activeDeliveries: 0, stops: 0, pickups: 0, dropoffs: 0 },
};

function buildUseCase(data: {
  vehicles?: Vehicle[];
  drivers?: Driver[];
  jobs?: DispatchJob[];
  activeJobsMap?: DispatchActiveJobsMap;
  audit?: AuditEntry[];
  alerts?: Alert[];
  jobsPage?: { jobs: DispatchJob[]; total: number } | null;
  positions?: Array<{ vehicleId: string; latitude: number; longitude: number; speedKph: number | null; recordedAt: string }>;
  devices?: Array<{ vehicleId: string; lastSeen: string }>;
}) {
  const vehicleRepo = { findAll: vi.fn().mockResolvedValue(data.vehicles ?? []) };
  const driverRepo = { findAll: vi.fn().mockResolvedValue(data.drivers ?? []) };
  const dispatchJobs = {
    listJobs: vi.fn().mockResolvedValue(data.jobs ?? []),
    listActiveJobsMap: vi.fn().mockResolvedValue(data.activeJobsMap ?? EMPTY_MAP),
    pageJobs: vi.fn().mockResolvedValue(
      data.jobsPage !== undefined
        ? data.jobsPage
        : { jobs: [...(data.jobs ?? [])].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 8), total: (data.jobs ?? []).length },
    ),
  };
  const alertRepo = { findAll: vi.fn().mockResolvedValue(data.alerts ?? []) };
  const positions = { listLatestPositions: vi.fn().mockResolvedValue(data.positions ?? []) };
  const chats = { listRecentChats: vi.fn().mockResolvedValue([]) };
  const auditLog = { query: vi.fn().mockResolvedValue(data.audit ?? []) };
  const config = {
    overview: {
      alertThresholdHours: 24,
      positionFreshnessMinutes: 60,
      cacheTtlSeconds: 30,
    },
    liveTracking: { offlineAfterMinutes: 15 },
  };

  return new OverviewUseCase(
    vehicleRepo as never,
    driverRepo as never,
    dispatchJobs as never,
    alertRepo as never,
    positions as never,
    chats as never,
    auditLog as never,
    config as never,
    { findAll: vi.fn().mockResolvedValue(data.devices ?? []) } as never,
  );
}

const ownerOperator = { tenantId: "t1", ownerOperatorId: "op-1" };

describe("OverviewUseCase operational vehicles", () => {
  it("returns active vehicles with their driver and active-job route", async () => {
    const useCase = buildUseCase({
      vehicles: [
        makeVehicle("348", { assignedDriverId: "d1" }),
        makeVehicle("902", { status: "maintenance" }),
      ],
      drivers: [makeDriver("d1", "348")],
      jobs: [makeJob({ id: "j1", assignedVehicleId: "348", assignedDriverId: "d1" })],
      activeJobsMap: {
        jobs: [{
          jobId: "j1",
          reference: "JOB-j1",
          status: "in_progress",
          assignedDriverId: "d1",
          assignedVehicleId: "348",
          waypoints: [
            { sequence: 1, type: "pickup", address: "Apapa Port, Lagos", latitude: null, longitude: null },
            { sequence: 2, type: "dropoff", address: "Sango Industrial Estate, Ogun", latitude: null, longitude: null },
          ],
          routeShape: null,
          routeEncoding: null,
        }],
        counts: { activeDeliveries: 1, stops: 2, pickups: 1, dropoffs: 1 },
      },
    });

    const result = await useCase.execute(ownerOperator);

    expect(result.vehiclesInOperation.total).toBe(1);
    expect(result.vehiclesInOperation.items[0]).toMatchObject({
      vehicleId: "348",
      driverName: "Driver d1",
      jobReference: "JOB-j1",
      pickupAddress: "Apapa Port, Lagos",
      dropoffAddress: "Sango Industrial Estate, Ogun",
      status: "active",
    });
  });

  it("leaves out active vehicles with no active job", async () => {
    const useCase = buildUseCase({
      vehicles: [makeVehicle("348"), makeVehicle("771")],
      jobs: [
        makeJob({ id: "j1", assignedVehicleId: "348" }),
        makeJob({ id: "j2", assignedVehicleId: "771", status: "delivered" }),
      ],
    });

    const result = await useCase.execute(ownerOperator);

    expect(result.vehiclesInOperation.items.map((item) => item.vehicleId)).toEqual(["348"]);
  });

  it("returns the eight most recent jobs for the enterprise account", async () => {
    const useCase = buildUseCase({
      jobs: Array.from({ length: 9 }, (_, i) => makeJob({
        id: `j${i}`,
        createdAt: new Date(Date.UTC(2026, 10, 1 + i)).toISOString(),
      })),
    });

    const result = await useCase.execute({ tenantId: "t1", ownerOperatorId: null });

    expect(result.jobs.total).toBe(9);
    expect(result.jobs.items).toHaveLength(8);
    expect(result.jobs.items[0].id).toBe("j8");
  });

  it("falls back to the jobs list for an in-progress job missing from the map", async () => {
    const useCase = buildUseCase({
      vehicles: [makeVehicle("771")],
      drivers: [makeDriver("d1", "771")],
      jobs: [makeJob({ id: "j2", assignedVehicleId: "771", assignedDriverId: "d1" })],
    });

    const result = await useCase.execute(ownerOperator);

    expect(result.vehiclesInOperation.items[0]).toMatchObject({
      driverName: "Driver d1",
      jobReference: "JOB-j2",
      pickupAddress: "Apapa Port, Lagos",
    });
  });
});

describe("OverviewUseCase recent activity", () => {
  it("maps an audit job status event to a readable title and route", async () => {
    const useCase = buildUseCase({
      vehicles: [makeVehicle("348")],
      jobs: [makeJob({ id: "j1", status: "in_progress", assignedVehicleId: "348" })],
      audit: [makeAuditEntry({
        id: "a1",
        entityType: "job",
        entityId: "j1",
        action: "status.changed.in_progress",
        metadata: { newStatus: "in_progress" },
      })],
    });

    const result = await useCase.execute(ownerOperator);

    expect(result.recentActivity[0]).toMatchObject({
      title: "Job in progress",
      description: "Apapa Port → Sango Industrial Estate",
      occurredAt: NOW,
    });
  });

  it("hides another operator's events and fills the feed from owned records", async () => {
    const useCase = buildUseCase({
      vehicles: [makeVehicle("348")],
      drivers: [makeDriver("d1", "348")],
      jobs: [makeJob({ id: "j1", assignedVehicleId: "348" })],
      audit: [
        makeAuditEntry({
          id: "foreign",
          entityType: "job",
          entityId: "other-job",
          action: "status.changed.completed",
        }),
        makeAuditEntry({
          id: "owned",
          entityType: "vehicle",
          entityId: "348",
          action: "vehicle.status.updated",
          metadata: { status: "active" },
        }),
      ],
    });

    const result = await useCase.execute(ownerOperator);
    const ids = result.recentActivity.map((item) => item.entityId);

    expect(ids).not.toContain("other-job");
    expect(ids).toContain("348");
    expect(result.recentActivity.find((item) => item.entityId === "348")?.title)
      .toBe("LAG-348 is active");
  });

  it("says what an alert was about and carries it for the details dialog", async () => {
    const alert = Alert.create({
      id: "a1",
      tenantId: "t1",
      type: "violation",
      severity: "high",
      status: "escalated",
      vehicleId: "348",
      jobId: null,
      details: { violation_type: "overspeeding", rule_name: "Overspeeding", recorded_value: "39 km/h", threshold: "30 km/h" },
      triggeredAt: new Date(NOW),
      acknowledgedAt: null,
      resolvedAt: null,
      escalatedAt: null,
      acknowledgedBy: null,
      resolvedBy: null,
    });
    const useCase = buildUseCase({
      vehicles: [makeVehicle("348"), makeVehicle("999", { ownerOperatorId: "op-2" })],
      alerts: [alert],
      audit: [
        makeAuditEntry({ id: "e1", entityType: "alert", entityId: "a1", action: "alert.triggered", actorId: "system" }),
        makeAuditEntry({ id: "e2", entityType: "alert", entityId: "a2", action: "alert.triggered", metadata: { vehicleId: "999" } }),
      ],
    });

    const result = await useCase.execute(ownerOperator);
    const item = result.recentActivity.find((row) => row.entityType === "alert");

    expect(result.recentActivity.filter((row) => row.entityType === "alert")).toHaveLength(1);
    expect(item).toMatchObject({
      title: "Mercedes-Benz Actros LAG-348 was speeding at 39 km/h",
      description: "Rule \"Overspeeding\" · limit 30 km/h",
      alert: { id: "a1", type: "violation", vehicleId: "348" },
      vehicle: { id: "348", plateNumber: "LAG-348" },
    });
  });

  it("builds a feed from current records when the audit log is empty", async () => {
    const useCase = buildUseCase({
      vehicles: [makeVehicle("348")],
      drivers: [makeDriver("d1", "348")],
      jobs: [makeJob({ id: "j1", assignedVehicleId: "348" })],
    });

    const result = await useCase.execute(ownerOperator);
    
    expect(result.recentActivity.map((item) => item.title)).toEqual([
      "Job in progress",
      "LAG-348 added",
      "Driver d1 is active",
    ]);
    expect(result.recentActivity[0].description).toBe("Apapa Port → Sango Industrial Estate");
  });
});

describe("OverviewUseCase report period", () => {
  it("takes the job total from dispatch and narrows the activity feed to the window", async () => {
    const useCase = buildUseCase({
      vehicles: [makeVehicle("348", { createdAt: "2026-01-05T09:00:00.000Z" })],
      jobs: [makeJob({ id: "j1", createdAt: "2026-11-20T09:00:00.000Z", updatedAt: "2026-11-20T10:00:00.000Z" })],
      jobsPage: { jobs: [makeJob({ id: "j1", createdAt: "2026-11-20T09:00:00.000Z" })], total: 7_250 },
    });

    const result = await useCase.execute(
      { tenantId: "t1", ownerOperatorId: null },
      { from: new Date("2026-11-01T00:00:00.000Z"), to: new Date("2026-12-01T00:00:00.000Z") },
    );

    expect(result.cards).toMatchObject({ totalJobs: 7_250, jobsAvailable: true });
    expect(result.recentActivity.map((item) => item.entityId)).toEqual(["j1"]);
  });

  it("says when dispatch could not be read instead of reporting no jobs", async () => {
    const useCase = buildUseCase({ jobsPage: null });

    const result = await useCase.execute({ tenantId: "t1", ownerOperatorId: null });

    expect(result.cards).toMatchObject({ totalJobs: 0, jobsAvailable: false });
  });

  it("counts a vehicle driving with no job as in operation", async () => {
    const useCase = buildUseCase({
      vehicles: [makeVehicle("348"), makeVehicle("771")],
      positions: [
        { vehicleId: "348", latitude: 6.5, longitude: 3.4, speedKph: 48, recordedAt: new Date().toISOString() },
        { vehicleId: "771", latitude: 6.5, longitude: 3.4, speedKph: 0, recordedAt: new Date().toISOString() },
      ],
    });

    const result = await useCase.execute(ownerOperator);

    expect(result.vehiclesInOperation.items).toEqual([expect.objectContaining({ vehicleId: "348", source: "tracking", jobStatus: null })]);
  });

  it("counts an individual's parked but reporting vehicles, driving first, and skips offline ones", async () => {
    const stale = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const useCase = buildUseCase({
      vehicles: [makeVehicle("771"), makeVehicle("348"), makeVehicle("900")],
      positions: [
        { vehicleId: "771", latitude: 6.5, longitude: 3.4, speedKph: 0, recordedAt: new Date().toISOString() },
        { vehicleId: "348", latitude: 6.5, longitude: 3.4, speedKph: 48, recordedAt: new Date().toISOString() },
        { vehicleId: "900", latitude: 6.5, longitude: 3.4, speedKph: 0, recordedAt: stale },
      ],
    });

    const result = await useCase.execute(ownerOperator, {}, { individual: true });

    expect(result.vehiclesInOperation.items).toEqual([
      expect.objectContaining({ vehicleId: "348", motion: "driving" }),
      expect.objectContaining({ vehicleId: "771", motion: "idle" }),
    ]);
  });

  it("keeps a parked vehicle whose tracker checks in without a GPS fix", async () => {
    const stale = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const useCase = buildUseCase({
      vehicles: [makeVehicle("771")],
      positions: [{ vehicleId: "771", latitude: 6.5, longitude: 3.4, speedKph: 40, recordedAt: stale }],
      devices: [{ vehicleId: "771", lastSeen: new Date().toISOString() }],
    });

    const result = await useCase.execute(ownerOperator, {}, { individual: true });

    expect(result.vehiclesInOperation.items).toEqual([expect.objectContaining({ vehicleId: "771", motion: "idle" })]);
  });
});
