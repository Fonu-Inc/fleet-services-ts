import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EncryptedDocumentStore } from "../../../apps/auth/src/encrypted-document-store";
import type { AppConfigService } from "@shared/config";
import type { DocumentExtraction, KybCheckResult } from "@auth/kyc";
import { NO_REGISTRY_FOR_CHECK, normalizePlate, vehicleWordsMatch } from "@auth/kyc";
import { InMemoryIdentityClaimRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-identity-claim.repository";
import { InMemoryOnboardingApplicationRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-onboarding-application.repository";
import { InMemoryOnboardingVehicleCheckRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-onboarding-vehicle-check.repository";
import { InMemoryOwnerOperatorIdCheckRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-owner-operator-id-check.repository";
import { GetOnboardingApplicationUseCase } from "@auth/onboarding/application/use-cases/get-onboarding-application.use-case";
import { UploadOnboardingApplicationDocumentUseCase } from "@auth/onboarding/application/use-cases/upload-onboarding-application-document.use-case";
import { OwnerOperatorIdCheckService } from "@auth/onboarding/application/services/owner-operator-id-check.service";
import { OnboardingVehicleCheckService } from "@auth/onboarding/application/services/onboarding-vehicle-check.service";
import { OwnerOperatorIdChecksAdmin } from "@auth/onboarding/application/owner-operator-id-checks.admin";
import { onboardingVerificationRequest } from "@auth/onboarding/application/kyc-request";
import { hashApplicationToken } from "@auth/onboarding/domain/onboarding-application.support";
import {
  VehicleCheckRefusedError,
  vehicleChecksAtUpload,
  vehicleCleared,
  vehicleDocumentChecks,
} from "@auth/onboarding/domain/onboarding-vehicle-check";
import type {
  StoredOnboardingApplication,
  StoredOnboardingApplicationVehicle,
  VehicleDocumentType,
} from "@auth/onboarding/domain/onboarding-application.repository";

const TOKEN = "applicant-token";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

function application(overrides: Partial<StoredOnboardingApplication> = {}): StoredOnboardingApplication {
  const now = new Date();
  return {
    id: "app-1",
    reference: "APP-2026-AAAA",
    tokenHash: hashApplicationToken(TOKEN),
    applicantType: "owner_operator",
    organizationName: "Arne Logistics Limited",
    businessEmail: "jane@example.com",
    organizationPhone: "+2348000000000",
    contactFullName: "Jane Ada Doe",
    identificationType: "nin",
    status: "draft",
    stage: "application",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as StoredOnboardingApplication;
}

function vehicle(overrides: Partial<StoredOnboardingApplicationVehicle> = {}): StoredOnboardingApplicationVehicle {
  const now = new Date();
  return {
    id: "veh-1",
    applicationId: "app-1",
    registrationNumber: "KJA-123 AB",
    vehicleType: "truck",
    make: "Toyota",
    model: "Hilux",
    year: 2020,
    engineNumber: null,
    chassisNumber: "JTDBR32E720123456",
    color: null,
    engineCapacity: null,
    odometerReading: null,
    purchaseType: null,
    purchaseTypeOther: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function licence(fields: Record<string, [string, number]>, outcome: DocumentExtraction["outcome"] = "extracted"): DocumentExtraction {
  return {
    documentId: "doc-1",
    documentType: "vehicle_license",
    outcome,
    fields: Object.entries(fields).map(([field, [value, confidence]]) => ({ field, value, confidence })) as DocumentExtraction["fields"],
    engine: "paddleocr",
    engineVersion: "1",
    extractedAt: new Date(),
  };
}

const readable = (overrides: Record<string, [string, number]> = {}) =>
  licence({
    registration_number: ["KJA123AB", 0.9],
    vehicle_make: ["TOYOTA", 0.9],
    vehicle_model: ["HILUX 2.7", 0.9],
    owner_name: ["JANE ADA DOE", 0.9],
    chassis_number: ["JTDBR32E720123456", 0.9],
    expiry_date: ["2099-01-31", 0.9],
    ...overrides,
  });

function plateAnswer(verdict: KybCheckResult["verdict"], owner = "Jane Ada Doe", extra: KybCheckResult["fields"] = []): KybCheckResult {
  return {
    check: "vehicle_registration",
    verdict,
    reference: "KJA123AB",
    summary: verdict === "unavailable" ? "No registry could answer this check." : "summary",
    fields: verdict === "match" || verdict === "mismatch"
      ? [{ name: "Registered owner", expected: "Jane Ada Doe", actual: owner, matched: verdict === "match" }, ...extra]
      : [],
    provider: verdict === "unavailable" ? "none" : "qoreid",
    checkedAt: new Date(),
  };
}

describe("Vehicle document checks at upload", () => {
  let applications: InMemoryOnboardingApplicationRepository;
  let checks: InMemoryOnboardingVehicleCheckRepository;
  let extract: ReturnType<typeof vi.fn>;
  let verifyVehicleRegistration: ReturnType<typeof vi.fn>;
  let serviceUrl: string;
  let upload: UploadOnboardingApplicationDocumentUseCase;

  beforeEach(async () => {
    applications = new InMemoryOnboardingApplicationRepository();
    checks = new InMemoryOnboardingVehicleCheckRepository();
    extract = vi.fn(async () => readable());
    verifyVehicleRegistration = vi.fn(async () => plateAnswer("match"));
    serviceUrl = "http://doc-extractor";
    const storage = { putObject: async ({ key }: { key: string }) => key, deleteObject: vi.fn() } as unknown as EncryptedDocumentStore;
    let ids = 0;
    const idGenerator = { generate: () => `id-${++ids}` };
    const config = { get documentExtraction() { return { serviceUrl }; } } as unknown as AppConfigService;
    upload = new UploadOnboardingApplicationDocumentUseCase(
      applications,
      storage,
      idGenerator,
      new GetOnboardingApplicationUseCase(applications),
      new InMemoryIdentityClaimRepository(),
      new OwnerOperatorIdCheckService(config, { extract } as never, {} as never, new InMemoryOwnerOperatorIdCheckRepository(), idGenerator),
      new OnboardingVehicleCheckService(config, { extract } as never, { verifyVehicleRegistration } as never, checks, idGenerator),
    );
    await applications.save(application());
    await applications.saveVehicle(vehicle());
  });

  const send = (documentType: VehicleDocumentType = "vehicle_license") => upload.execute({
    applicationId: "app-1",
    applicationToken: TOKEN,
    documentType,
    vehicleId: "veh-1",
    file: { originalname: "paper.png", mimetype: "image/png", size: PNG.byteLength, buffer: PNG },
  });

  async function refusal(documentType: VehicleDocumentType = "vehicle_license"): Promise<VehicleCheckRefusedError> {
    const error = await send(documentType).then(() => null, (e: Error) => e);
    expect(error).toBeInstanceOf(VehicleCheckRefusedError);
    return error as VehicleCheckRefusedError;
  }

  async function stored(documentType: VehicleDocumentType = "vehicle_license") {
    const docs = await applications.findDocumentsByApplicationId("app-1");
    return docs.find((d) => d.documentType === documentType);
  }

  it("passes a licence on the plate, details and expiry without asking the registry", async () => {
    const result = await send();

    expect(result.vehicleCheck).toEqual({
      vehicleId: "veh-1",
      documentType: "vehicle_license",
      outcome: "passed",
      reason: null,
      message: "Vehicle confirmed.",
      mismatchedFields: [],
      steps: { read: "passed", details: "passed", registry: "not_run" },
    });
    expect(await stored()).toMatchObject({ status: "approved", reviewedBy: "system" });
    expect(verifyVehicleRegistration).not.toHaveBeenCalled();
    const check = await checks.latestForDocument("veh-1", "vehicle_license");
    expect(vehicleCleared(check, vehicle(), application())).toBe(true);
  });

  it("passes a proof of ownership at the registry under the owner operator's name", async () => {
    const result = await send("proof_of_ownership");

    expect(result.vehicleCheck).toMatchObject({ documentType: "proof_of_ownership", outcome: "passed", steps: { registry: "passed" } });
    expect(verifyVehicleRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ registrationNumber: "KJA123AB", expectedOwnerName: "Jane Ada Doe", make: "Toyota" }),
      expect.anything(),
    );
    expect(await stored("proof_of_ownership")).toMatchObject({ status: "approved" });
  });

  it("refuses an unreadable plate before any registry call", async () => {
    extract.mockResolvedValue(readable({ registration_number: ["KJA123AB", 0.3] }));

    const error = await refusal("proof_of_ownership");

    expect(error.message).toBe("We couldn't read your proof of ownership clearly. Upload a sharper scan or photo.");
    expect(error.field).toBe("proof_of_ownership");
    expect(error.vehicleCheck.steps).toEqual({ read: "failed", details: "not_run", registry: "not_run" });
    expect(verifyVehicleRegistration).not.toHaveBeenCalled();
    expect(await stored("proof_of_ownership")).toMatchObject({ status: "rejected" });
  });

  it("does not need the owner's name on a licence", async () => {
    extract.mockResolvedValue(readable({ owner_name: ["JOHN DOE", 0.3] }));

    expect((await send()).vehicleCheck?.outcome).toBe("passed");
  });

  it.each(["vehicle_license", "proof_of_ownership", "roadworthiness_certificate"] as const)(
    "refuses a %s for another plate",
    async (documentType) => {
      extract.mockResolvedValue(readable({ registration_number: ["LSR456XY", 0.9] }));

      const error = await refusal(documentType);

      expect(error.vehicleCheck.reason).toBe("plate_mismatch");
      expect(verifyVehicleRegistration).not.toHaveBeenCalled();
    },
  );

  it("names the typed details the licence contradicts", async () => {
    extract.mockResolvedValue(readable({ vehicle_make: ["NISSAN", 0.9], vehicle_model: ["CABSTAR", 0.9] }));

    const error = await refusal();

    expect(error.message).toBe('Make "Toyota" was entered, your vehicle licence reads "NISSAN". Model "Hilux" was entered, your vehicle licence reads "CABSTAR". Correct the vehicle details, or upload the licence for this vehicle.');
    expect(error.vehicleCheck.mismatchedFields).toEqual(["make", "model"]);
  });

  it("refuses an owner operator's proof of ownership in someone else's name before any registry call", async () => {
    extract.mockResolvedValue(readable({ owner_name: ["JOHN DOE", 0.9] }));

    const error = await refusal("proof_of_ownership");

    expect(error.message).toBe("The owner's name on your proof of ownership doesn't match the name on your application.");
    expect(verifyVehicleRegistration).not.toHaveBeenCalled();
  });

  it("never compares an enterprise's owner name, on the document or at the registry", async () => {
    await applications.save(application({ applicantType: "enterprise" }));
    extract.mockResolvedValue(readable({ owner_name: ["MUSA BELLO", 0.9] }));
    verifyVehicleRegistration.mockResolvedValue({ ...plateAnswer("match"), fields: [] });

    const result = await send("proof_of_ownership");

    expect(result.vehicleCheck?.outcome).toBe("passed");
    expect(verifyVehicleRegistration).toHaveBeenCalledWith(expect.objectContaining({ expectedOwnerName: null }), expect.anything());
    const check = await checks.latestForDocument("veh-1", "proof_of_ownership");
    expect(check?.steps.map((step) => step.step)).not.toContain("owner_match");
    expect(vehicleCleared(check, vehicle(), application({ applicantType: "enterprise", organizationName: "Renamed Ltd" }))).toBe(true);
  });

  it("refuses an expired licence", async () => {
    extract.mockResolvedValue(readable({ expiry_date: ["2020-01-31", 0.9] }));

    const error = await refusal();

    expect(error.message).toBe("Your vehicle licence expired on 31 January 2020. Renew it and upload the current one.");
    expect(verifyVehicleRegistration).not.toHaveBeenCalled();
  });

  it("refuses an expired roadworthiness certificate, read with the licence layout", async () => {
    extract.mockResolvedValue(readable({ expiry_date: ["2020-01-31", 0.9] }));

    const error = await refusal("roadworthiness_certificate");

    expect(error.message).toBe("Your roadworthiness certificate expired on 31 January 2020. Renew it and upload the current one.");
    expect(error.field).toBe("roadworthiness_certificate");
    expect(extract).toHaveBeenCalledWith(expect.objectContaining({ documentType: "vehicle_license" }));
  });

  it("does not ask a proof of ownership for an expiry", async () => {
    extract.mockResolvedValue(readable({ expiry_date: ["2020-01-31", 0.9] }));

    expect((await send("proof_of_ownership")).vehicleCheck?.outcome).toBe("passed");
  });

  it("refuses when the registry holds the plate under someone else", async () => {
    verifyVehicleRegistration.mockResolvedValue(plateAnswer("mismatch", "Musa Bello"));

    const error = await refusal("proof_of_ownership");

    expect(error.vehicleCheck.reason).toBe("registry_mismatch");
    expect(JSON.stringify(error.vehicleCheck)).not.toContain("Musa");
    expect((await checks.latestForDocument("veh-1", "proof_of_ownership"))?.registryOwner).toBe("Musa Bello");
  });

  it("refuses when the registry holds a different make", async () => {
    verifyVehicleRegistration.mockResolvedValue(
      plateAnswer("match", "Jane Ada Doe", [{ name: "Vehicle make", expected: "Toyota", actual: "Nissan", matched: false }]),
    );

    expect((await refusal("proof_of_ownership")).vehicleCheck.reason).toBe("registry_mismatch");
  });

  it("refuses an unknown plate", async () => {
    verifyVehicleRegistration.mockResolvedValue(plateAnswer("not_found"));

    expect((await refusal("proof_of_ownership")).vehicleCheck.reason).toBe("registry_not_found");
  });

  it("asks the applicant to try again when the provider is down", async () => {
    verifyVehicleRegistration.mockResolvedValue(plateAnswer("unavailable"));

    const error = await refusal("proof_of_ownership");

    expect(error.unavailable).toBe(true);
    expect(error.message).toBe("We couldn't check your proof of ownership right now. Try again shortly.");
  });

  it("sends the vehicle to an admin when no registry is configured", async () => {
    verifyVehicleRegistration.mockResolvedValue({ ...plateAnswer("unavailable"), summary: NO_REGISTRY_FOR_CHECK });

    const result = await send("proof_of_ownership");

    expect(result.vehicleCheck).toMatchObject({ outcome: "review", reason: "registry_unsupported", steps: { registry: "review" } });
    expect(await stored("proof_of_ownership")).toMatchObject({ status: "pending" });
  });

  it("skips the upload check where no document reader is configured", async () => {
    serviceUrl = "";

    const result = await send();

    expect(result.vehicleCheck).toBeUndefined();
    expect(await checks.latestForDocument("veh-1", "vehicle_license")).toBeNull();
  });

  it("takes the registry evidence from the proof of ownership and blocks on any paper not cleared", async () => {
    await send("proof_of_ownership");
    await send();
    extract.mockResolvedValue(readable({ expiry_date: ["2020-01-31", 0.9] }));
    await send("roadworthiness_certificate").catch(() => undefined);

    const evidence = await vehicleChecksAtUpload(checks, application(), [vehicle()]);
    const all = await vehicleDocumentChecks(checks, application(), [vehicle()]);

    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ state: "cleared", check: { documentType: "proof_of_ownership" } });
    expect(all.filter((entry) => entry.state === "not_cleared").map((entry) => entry.check.documentType)).toEqual(["roadworthiness_certificate"]);
  });

  it("leaves a cleared vehicle out of the submit-time registry checks", async () => {
    await send("proof_of_ownership");
    const documents = await applications.findDocumentsByApplicationId("app-1");

    const request = onboardingVerificationRequest(application(), documents, [vehicle()], false, new Set(["veh-1"]));

    expect(request.checks).not.toContain("vehicle_registration");
    expect(request.vehicles).toEqual([]);
  });

  it("lists failed vehicle checks per paper on the applicant's KYC review row and lets an admin verify the latest", async () => {
    verifyVehicleRegistration.mockResolvedValue(plateAnswer("not_found"));
    await send("proof_of_ownership").catch(() => undefined);
    await send();
    const idChecks = new InMemoryOwnerOperatorIdCheckRepository(checks);
    const storage = { createPresignedDownloadUrl: async () => "https://objects.test/x" } as unknown as EncryptedDocumentStore;
    const admin = new OwnerOperatorIdChecksAdmin(idChecks, applications, storage, checks);

    const listed = await admin.list({}, 10);

    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ subjectType: "owner_operator", status: "rejected" });
    expect(listed.items[0]!.ownerOperator.vehicles).toEqual(expect.arrayContaining([
      expect.objectContaining({ vehicleId: "veh-1", documentType: "proof_of_ownership", documentLabel: "Proof of ownership", status: "rejected", attemptCount: 1 }),
      expect.objectContaining({ vehicleId: "veh-1", documentType: "vehicle_license", status: "verified" }),
    ]));

    const check = await checks.latestForDocument("veh-1", "proof_of_ownership");
    const verified = await admin.verifyVehicle(check!.id, { id: "admin-1", email: "admin@example.com" });

    expect(verified.kind).toBe("verified");
    expect(await stored("proof_of_ownership")).toMatchObject({ status: "approved", reviewedBy: "admin-1" });
    expect((await admin.list({ statuses: ["verified"] }, 10)).items).toHaveLength(1);
  });
});

describe("Vehicle matching", () => {
  it("normalises plates", () => {
    expect(normalizePlate("kja-123 ab")).toBe("KJA123AB");
  });

  it("matches make and model word by word", () => {
    expect(vehicleWordsMatch("Toyota", "TOYOTA")).toBe(true);
    expect(vehicleWordsMatch("Hilux", "HILUX 2.7")).toBe(true);
    expect(vehicleWordsMatch("Mercedes-Benz", "MERCEDES BENZ")).toBe(true);
    expect(vehicleWordsMatch("Toyota", "Nissan")).toBe(false);
  });
});
