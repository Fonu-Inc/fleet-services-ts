import { beforeEach, describe, expect, it, vi } from "vitest";
import { Device } from "../../../apps/fleet/src/contexts/fleet/devices/domain/entities/device.entity";
import { InMemoryDeviceRepository } from "../../../apps/fleet/src/contexts/fleet/devices/infrastructure/repositories/in-memory-device.repository";
import { StartDeviceVerificationUseCase } from "../../../apps/fleet/src/contexts/fleet/devices/application/use-cases/start-device-verification.use-case";
import { AssignDeviceToVehicleUseCase } from "../../../apps/fleet/src/contexts/fleet/devices/application/use-cases/assign-device-to-vehicle.use-case";
import { RetryTraccarRegistrationsUseCase } from "../../../apps/fleet/src/contexts/fleet/devices/application/use-cases/retry-traccar-registrations.use-case";
import { InstallationHandoverUseCases } from "../../../apps/fleet/src/contexts/fleet/devices/application/use-cases/installation-handover.use-cases";
import { CreateVehicleUseCase } from "../../../apps/fleet/src/contexts/fleet/vehicles/application/use-cases/create-vehicle.use-case";
import { InMemoryVehicleRepository } from "../../../apps/fleet/src/contexts/fleet/vehicles/infrastructure/repositories/in-memory-vehicle.repository";
import { FleetRuleError } from "../../../apps/fleet/src/contexts/fleet/shared/domain/errors/fleet-rule.error";
import { VehicleNotFoundError } from "../../../apps/fleet/src/contexts/fleet/vehicles";
import { ComplianceDocumentsUseCase } from "../../../apps/fleet/src/compliance-documents.use-case";
import type { ComplianceReminderWindowService } from "../../../apps/fleet/src/compliance-reminder-window.service";
import type {
  ComplianceDocumentFilters,
  ComplianceDocumentRepository,
  StoredComplianceDocument,
} from "../../../apps/fleet/src/compliance-document.repository";

class DocumentStore implements Pick<ComplianceDocumentRepository, "save" | "findById" | "findAllByTenant"> {
  docs = new Map<string, StoredComplianceDocument>();
  async save(doc: StoredComplianceDocument) {
    this.docs.set(doc.id, { ...doc });
  }
  async findById(id: string, tenantId: string) {
    const doc = this.docs.get(id);
    return doc && doc.tenantId === tenantId ? { ...doc } : null;
  }
  async findAllByTenant(tenantId: string, filters?: ComplianceDocumentFilters) {
    return [...this.docs.values()].filter((doc) => doc.tenantId === tenantId
      && (filters?.includeSuperseded || doc.supersededAt === null)
      && (!filters?.vehicleId || doc.vehicleId === filters.vehicleId)
      && (!filters?.documentType || doc.documentType === filters.documentType));
  }
  current() {
    return [...this.docs.values()].filter((doc) => doc.supersededAt === null);
  }
}

const TENANT = "tenant-1";
const VEHICLE = {
  registrationNumber: "LSD-123-XA",
  vehicleType: "tricycle",
  make: "Mercedes-Benz",
  model: "Actros 1844",
  year: 1970,
  chassisNumber: "WDB96",
};

function device(id: string, overrides: Partial<Parameters<typeof Device.create>[0]> = {}) {
  return Device.create({
    id,
    imei: "359779090012345",
    manufacturer: "Teltonika",
    model: "FMB920",
    firmwareVersion: "3.28.07",
    tenantId: TENANT,
    lifecycleStatus: "configured",
    vehicleId: null,
    signalStrength: null,
    batteryLevel: null,
    lastSeen: null,
    assignedAt: null,
    ...overrides,
  });
}

describe("installation handover", () => {
  let devices: InMemoryDeviceRepository;
  let vehicles: InMemoryVehicleRepository;
  let handover: InstallationHandoverUseCases;
  let documents: DocumentStore;
  const register = vi.fn(async (_input: { imei: string; name: string }) => ({ traccarDeviceId: "123" }));
  let ids = 0;

  beforeEach(() => {
    register.mockClear();
    devices = new InMemoryDeviceRepository();
    vehicles = new InMemoryVehicleRepository();
    const runtime = { generateId: () => `veh-${++ids}`, getDefaultTenantId: () => TENANT } as never;
    const config = { fleet: { deviceVerificationWindowMinutes: 30 } } as never;
    documents = new DocumentStore();
    handover = new InstallationHandoverUseCases(
      devices,
      vehicles,
      new StartDeviceVerificationUseCase(devices, config),
      new CreateVehicleUseCase(vehicles, runtime, { assertRoomFor: async () => {} } as never),
      new AssignDeviceToVehicleUseCase(devices, vehicles, { publish: vi.fn(async () => {}) } as never),
      new RetryTraccarRegistrationsUseCase(devices, { register, deregister: async () => {} }),
      undefined,
      new ComplianceDocumentsUseCase(documents as unknown as ComplianceDocumentRepository, { reminderDays: 7 } as ComplianceReminderWindowService),
    );
  });

  it("opens verification on configured devices and skips, refuses or misses the rest", async () => {
    await devices.save(device("dev-1"));
    await devices.save(device("dev-2", { verificationStatus: "waiting", verificationDeadline: new Date().toISOString(), traccarDeviceId: "456" }));
    await devices.save(device("dev-3", { lifecycleStatus: "registered" }));
    await devices.save(device("dev-4", { tenantId: "tenant-2" }));

    const results = await handover.beginVerification(TENANT, ["dev-1", "dev-2", "dev-3", "dev-4"]);

    expect(results.map((r) => [r.deviceId, r.outcome])).toEqual([
      ["dev-1", "started"],
      ["dev-2", "skipped"],
      ["dev-3", "refused"],
      ["dev-4", "missing"],
    ]);
    expect(register).toHaveBeenCalledWith({ imei: "359779090012345", name: "Teltonika FMB920 (359779090012345)" });
    expect((await devices.findById("dev-1", TENANT))?.toPrimitives()).toMatchObject({
      traccarDeviceId: "123", provisionStatus: "registered", verificationStatus: "waiting", lastSeen: null,
    });
    expect(await handover.beginVerification(TENANT, ["dev-1"])).toEqual([{ deviceId: "dev-1", outcome: "skipped" }]);
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("does not start the timer if registration fails, and retries on the next installer request", async () => {
    await devices.save(device("dev-1", { lifecycleStatus: "assignable", provisionStatus: "pending" }));
    register.mockRejectedValueOnce(new Error("Traccar unavailable"));

    expect(await handover.beginVerification(TENANT, ["dev-1"])).toEqual([{
      deviceId: "dev-1", outcome: "refused", reason: "Traccar registration did not complete. Retry device verification.",
    }]);
    expect((await devices.findById("dev-1", TENANT))?.toPrimitives()).toMatchObject({
      traccarDeviceId: null, provisionStatus: "failed", provisionAttempts: 1, provisionError: "Traccar unavailable",
      verificationStatus: null, verificationDeadline: null,
    });
    expect(await handover.beginVerification(TENANT, ["dev-1"])).toEqual([{ deviceId: "dev-1", outcome: "started" }]);
    expect((await devices.findById("dev-1", TENANT))?.toPrimitives()).toMatchObject({
      traccarDeviceId: "123", provisionStatus: "registered", provisionError: null, verificationStatus: "waiting",
    });
  });

  it("opens a fresh window if an older installation was already waiting without a Traccar ID", async () => {
    const expired = new Date(Date.now() - 60_000).toISOString();
    await devices.save(device("dev-1", { verificationStatus: "waiting", verificationDeadline: expired }));
    expect(await handover.beginVerification(TENANT, ["dev-1"])).toEqual([{ deviceId: "dev-1", outcome: "started" }]);
    const stored = await devices.findById("dev-1", TENANT);
    expect(stored?.traccarDeviceId).toBe("123");
    expect(Date.parse(stored?.verificationDeadline ?? "")).toBeGreaterThan(Date.now());
  });

  it("starts verification if the background sweep saved the registration first", async () => {
    const pending = device("dev-1");
    await devices.save(pending);
    register.mockImplementationOnce(async () => {
      await devices.saveProvisioning(pending, pending.withProvisioning({ traccarDeviceId: "123", provisionStatus: "registered" }));
      return { traccarDeviceId: "123" };
    });
    expect(await handover.beginVerification(TENANT, ["dev-1"])).toEqual([{ deviceId: "dev-1", outcome: "started" }]);
    expect((await devices.findById("dev-1", TENANT))?.traccarDeviceId).toBe("123");
  });

  it("automatically recovers an old job without reopening an already registered timeout", async () => {
    await devices.save(device("dev-1", { lifecycleStatus: "assignable", verificationStatus: "failed", verificationError: "timeout" }));
    await devices.save(device("dev-2", {
      imei: "359779090012346", lifecycleStatus: "assignable", traccarDeviceId: "222",
      verificationStatus: "failed", verificationError: "timeout",
    }));
    expect(await handover.beginVerification(TENANT, ["dev-1", "dev-2"], true)).toEqual([
      { deviceId: "dev-1", outcome: "started" },
      { deviceId: "dev-2", outcome: "skipped" },
    ]);
    expect(register).toHaveBeenCalledTimes(1);
    expect((await devices.findById("dev-1", TENANT))?.verificationStatus).toBe("waiting");
    expect((await devices.findById("dev-2", TENANT))?.verificationStatus).toBe("failed");
  });

  it("honors the Traccar retry delay during automatic reconciliation", async () => {
    await devices.save(device("dev-1", {
      provisionStatus: "failed", provisionAttempts: 1, provisionNextAttemptAt: new Date(Date.now() + 300_000).toISOString(),
    }));
    expect(await handover.beginVerification(TENANT, ["dev-1"], true)).toEqual([{ deviceId: "dev-1", outcome: "skipped" }]);
    expect(register).not.toHaveBeenCalled();
  });

  it("creates the vehicle once per registration and assigns the verified device", async () => {
    await devices.save(device("dev-1", { lifecycleStatus: "verified_online", verificationStatus: "verified" }));

    const first = await handover.handOver(TENANT, { deviceId: "dev-1", vehicle: VEHICLE });
    const again = await handover.handOver(TENANT, { deviceId: "dev-1", vehicle: VEHICLE });

    expect(again.vehicleId).toBe(first.vehicleId);
    expect(await vehicles.findAll({ tenantId: TENANT })).toHaveLength(1);
    const vehicle = await vehicles.findByPlateNumber("LSD-123-XA", TENANT);
    expect(vehicle?.toPrimitives()).toMatchObject({ make: "Mercedes-Benz", model: "Actros 1844", year: null, type: null, vin: null });
    expect((await devices.findById("dev-1", TENANT))?.toPrimitives()).toMatchObject({ lifecycleStatus: "assigned", vehicleId: first.vehicleId });
  });

  it("refuses a device that is not verified", async () => {
    await devices.save(device("dev-1"));

    await expect(handover.handOver(TENANT, { deviceId: "dev-1", vehicle: VEHICLE })).rejects.toBeInstanceOf(FleetRuleError);
  });

  describe("vehicle papers", () => {
    const PAPERS = [
      { documentType: "vehicle_license", expiryDate: "2027-03-31" },
      { documentType: "roadworthiness_certificate", expiryDate: "2027-01-15" },
    ];

    beforeEach(async () => {
      await devices.save(device("dev-1", { lifecycleStatus: "verified_online", verificationStatus: "verified" }));
    });

    it("files each paper as the vehicle's compliance document, once", async () => {
      const first = await handover.handOver(TENANT, { deviceId: "dev-1", vehicle: { ...VEHICLE, papers: PAPERS } });
      await handover.handOver(TENANT, { deviceId: "dev-1", vehicle: { ...VEHICLE, papers: PAPERS } });

      const filed = documents.current();
      expect(filed).toHaveLength(2);
      expect(filed.map((doc) => [doc.vehicleId, doc.documentType, doc.documentName, doc.expiryDate]).sort()).toEqual([
        [first.vehicleId, "roadworthiness_certificate", "Roadworthiness certificate", "2027-01-15"],
        [first.vehicleId, "vehicle_license", "Vehicle licence", "2027-03-31"],
      ]);
      expect(documents.docs.size).toBe(2);
    });

    it("renews on a later expiry and ignores an earlier one", async () => {
      const { vehicleId } = await handover.handOver(TENANT, { deviceId: "dev-1", vehicle: { ...VEHICLE, papers: [PAPERS[0]!] } });
      const original = documents.current()[0]!;
      await documents.save({ ...original, lastReminderOffset: 7 });

      await handover.recordPapers(TENANT, vehicleId, [{ documentType: "vehicle_license", expiryDate: "2026-12-31" }]);
      expect(documents.current().map((doc) => doc.expiryDate)).toEqual(["2027-03-31"]);

      await handover.recordPapers(TENANT, vehicleId, [{ documentType: "vehicle_license", expiryDate: "2028-03-31" }]);
      const current = documents.current();
      expect(current).toHaveLength(1);
      expect(current[0]).toMatchObject({ expiryDate: "2028-03-31", lastReminderOffset: null, expiredAlertedAt: null });
      expect(documents.docs.get(original.id)).toMatchObject({ supersededById: current[0]!.id, lastReminderOffset: null });
    });

    it("refuses papers for a vehicle that is not the tenant's", async () => {
      await expect(handover.recordPapers(TENANT, "veh-missing", PAPERS)).rejects.toBeInstanceOf(VehicleNotFoundError);
      expect(documents.docs.size).toBe(0);
    });
  });
});
