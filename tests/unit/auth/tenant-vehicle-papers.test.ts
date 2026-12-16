import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfigService } from "@shared/config";
import { vehiclePapersPendingSql } from "@shared/devices";
import type { DocumentExtraction, KybCheckResult } from "@auth/kyc";
import { InMemoryOnboardingApplicationRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-onboarding-application.repository";
import { InMemoryOnboardingVehicleCheckRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-onboarding-vehicle-check.repository";
import { evaluateVehiclePaper } from "@auth/onboarding/application/services/vehicle-paper-check";
import { vehicleCheckMessage } from "@auth/onboarding/domain/onboarding-vehicle-check";
import type { StoredOnboardingApplication } from "@auth/onboarding/domain/onboarding-application.repository";
import type { EncryptedDocumentStore } from "../../../apps/auth/src/encrypted-document-store";
import {
  TenantVehiclePapersService,
  type TenantVehicle,
  type TenantVehicleReader,
} from "../../../apps/auth/src/tenant-vehicle-papers.service";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

function read(fields: Record<string, string>): DocumentExtraction {
  return {
    documentId: "doc-1",
    documentType: "vehicle_license",
    outcome: "extracted",
    fields: Object.entries(fields).map(([field, value]) => ({ field, value, confidence: 0.95 })) as DocumentExtraction["fields"],
    engine: "paddleocr",
    engineVersion: "1",
    extractedAt: new Date(),
  };
}

const licence = (overrides: Record<string, string> = {}) => read({
  registration_number: "KJA123AB",
  vehicle_make: "LEXUS",
  vehicle_model: "RX350",
  vehicle_color: "GREY",
  expiry_date: "2099-01-31",
  ...overrides,
});

const registry: KybCheckResult = {
  check: "vehicle_registration",
  verdict: "match",
  reference: "KJA123AB",
  summary: "found",
  fields: [{ name: "Registered owner", expected: "Arne Logistics Limited", actual: "ARNE LOGISTICS LTD", matched: true }],
  provider: "qoreid",
  checkedAt: new Date(),
};

describe("vehicle paper check", () => {
  const typed = {
    registrationNumber: "KJA-123 AB",
    make: "Lexus",
    model: "RX350",
    chassisNumber: null,
    engineNumber: null,
    color: "Black",
  };

  it("names the colour typed and the colour the licence reads", async () => {
    const draft = await evaluateVehiclePaper(
      { extractor: { extract: vi.fn(async () => licence()) }, registry: { verifyVehicleRegistration: vi.fn() } as never },
      { applicantType: "enterprise", expectedOwner: "Arne Logistics Limited", vehicle: typed, registrySubject: {} },
      { id: "doc-1", documentType: "vehicle_license", mimeType: "image/png" },
      PNG,
    );
    expect(draft.reason).toBe("details_mismatch");
    expect(draft.mismatchedFields).toEqual(["color"]);
    expect(draft.mismatches).toEqual([{ field: "color", entered: "Black", read: "GREY" }]);
    expect(vehicleCheckMessage({ ...draft, applicantType: "enterprise", documentType: "vehicle_license" }))
      .toBe('Colour "Black" was entered, your vehicle licence reads "GREY". Correct the vehicle details, or upload the licence for this vehicle.');
  });

  it("reads gray and grey as one colour", async () => {
    const draft = await evaluateVehiclePaper(
      { extractor: { extract: vi.fn(async () => licence({ vehicle_color: "Gray" })) }, registry: { verifyVehicleRegistration: vi.fn() } as never },
      { applicantType: "enterprise", expectedOwner: "Arne Logistics Limited", vehicle: { ...typed, color: "grey" }, registrySubject: {} },
      { id: "doc-1", documentType: "vehicle_license", mimeType: "image/png" },
      PNG,
    );
    expect(draft.outcome).toBe("passed");
  });
});

describe("papers for a vehicle added in the app", () => {
  let checks: InMemoryOnboardingVehicleCheckRepository;
  let applications: InMemoryOnboardingApplicationRepository;
  let extract: ReturnType<typeof vi.fn>;
  let fleet: TenantVehicle[];
  let service: TenantVehiclePapersService;
  let fileVehiclePapers: ReturnType<typeof vi.fn>;
  let ids = 0;

  beforeEach(async () => {
    checks = new InMemoryOnboardingVehicleCheckRepository();
    applications = new InMemoryOnboardingApplicationRepository();
    await applications.save({
      id: "app-1",
      reference: "APP-2026-AAAA",
      tenantId: "tenant-1",
      applicantType: "enterprise",
      organizationName: "Arne Logistics Limited",
      businessEmail: "ops@arne.example",
      organizationPhone: "+2348000000000",
      contactFullName: "Jane Doe",
      status: "approved",
      stage: "fleet_ready",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as StoredOnboardingApplication);
    extract = vi.fn(async () => licence({ vehicle_color: "BLACK" }));
    fleet = [{ id: "veh-1", plateNumber: "KJA-123-AB", make: "Lexus", model: "RX350", vin: null, engineNumber: null, color: "Black", papersRequired: true }];
    fileVehiclePapers = vi.fn(async () => ({ ok: true }));
    const reader = { find: vi.fn(async (_tenant: string, wanted: readonly string[]) => fleet.filter((v) => wanted.includes(v.id))) } as unknown as TenantVehicleReader;
    service = new TenantVehiclePapersService(
      { documentExtraction: { serviceUrl: "http://reader" } } as unknown as AppConfigService,
      { extract } as never,
      { verifyVehicleRegistration: vi.fn(async () => registry) } as never,
      checks,
      { generate: () => `id-${++ids}` },
      applications,
      { putObject: vi.fn(async () => "key") } as unknown as EncryptedDocumentStore,
      reader,
      undefined,
      { fileVehiclePapers } as never,
    );
  });

  const file = { originalname: "paper.png", mimetype: "image/png", size: PNG.length, buffer: PNG };

  it("clears the vehicle once all three papers pass", async () => {
    await service.upload("tenant-1", "veh-1", "vehicle_license", file);
    await service.upload("tenant-1", "veh-1", "roadworthiness_certificate", { ...file, buffer: Buffer.concat([PNG, Buffer.from([1])]) });
    let [standing] = await service.standing("tenant-1", ["veh-1"]);
    expect(standing.cleared).toBe(false);
    expect(standing.papers.find((p) => p.documentType === "proof_of_ownership")?.status).toBe("missing");

    const result = await service.upload("tenant-1", "veh-1", "proof_of_ownership", { ...file, buffer: Buffer.concat([PNG, Buffer.from([2])]) });
    expect(result.check.outcome).toBe("passed");
    [standing] = await service.standing("tenant-1", ["veh-1"]);
    expect(standing).toMatchObject({ vehicleId: "veh-1", required: true, cleared: true });
  });

  it("files a passed paper with an expiry as the vehicle's compliance document", async () => {
    await service.upload("tenant-1", "veh-1", "vehicle_license", file);
    await service.upload("tenant-1", "veh-1", "proof_of_ownership", { ...file, buffer: Buffer.concat([PNG, Buffer.from([2])]) });
    extract.mockResolvedValueOnce(licence({ vehicle_color: "GREY" }));
    await service.upload("tenant-1", "veh-1", "roadworthiness_certificate", { ...file, buffer: Buffer.concat([PNG, Buffer.from([3])]) });

    expect(fileVehiclePapers).toHaveBeenCalledTimes(1);
    expect(fileVehiclePapers).toHaveBeenCalledWith("tenant-1", "veh-1", [{ documentType: "vehicle_license", expiryDate: "2099-01-31" }]);
  });

  it("returns a failed paper with its own reason instead of refusing it", async () => {
    extract.mockResolvedValueOnce(licence({ vehicle_color: "GREY" }));
    const result = await service.upload("tenant-1", "veh-1", "vehicle_license", file);
    expect(result.check.outcome).toBe("failed");
    expect(result.check.message).toContain('Colour "Black" was entered, your vehicle licence reads "GREY".');
    expect(result.papers.papers.find((p) => p.documentType === "vehicle_license")?.status).toBe("failed");
  });

  it("asks for papers again once the plate changes", async () => {
    await service.upload("tenant-1", "veh-1", "vehicle_license", file);
    fleet[0] = { ...fleet[0], plateNumber: "LAG-999-ZZ" };
    const [standing] = await service.standing("tenant-1", ["veh-1"]);
    expect(standing.papers.find((p) => p.documentType === "vehicle_license")?.status).toBe("missing");
  });

  it("refuses a file already filed for another account", async () => {
    await service.upload("tenant-1", "veh-1", "vehicle_license", file);
    const [mine] = await checks.latestForTenantVehicles("tenant-1", ["veh-1"]);
    await checks.save({ ...mine, id: "theirs", tenantId: "tenant-2" });
    await expect(service.upload("tenant-1", "veh-1", "vehicle_license", file)).rejects.toThrow("already filed for another account");
  });

  it("leaves other tenants' vehicles out", async () => {
    await expect(service.upload("tenant-1", "veh-404", "vehicle_license", file)).rejects.toThrow("Vehicle not found");
  });
});

describe("pending papers SQL", () => {
  it("only holds back vehicles added in the app", () => {
    const sql = vehiclePapersPendingSql("v");
    expect(sql).toContain("v.papers_required");
    expect(sql).toContain("< 3");
  });
});
