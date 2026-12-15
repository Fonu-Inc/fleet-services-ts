import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EncryptedDocumentStore } from "../../../apps/auth/src/encrypted-document-store";
import type { DuplicateChecks } from "../../../apps/auth/src/duplicate-checks";
import type { AppConfigService } from "@shared/config";
import type { DocumentExtraction } from "@auth/kyc";
import { InMemoryIdentityClaimRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-identity-claim.repository";
import { InMemoryOnboardingApplicationRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-onboarding-application.repository";
import { InMemoryOnboardingVehicleCheckRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-onboarding-vehicle-check.repository";
import { InMemoryOwnerOperatorIdCheckRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-owner-operator-id-check.repository";
import { GetOnboardingApplicationUseCase } from "@auth/onboarding/application/use-cases/get-onboarding-application.use-case";
import { UploadOnboardingApplicationDocumentUseCase } from "@auth/onboarding/application/use-cases/upload-onboarding-application-document.use-case";
import {
  AddApplicationVehicleUseCase,
  DuplicateVehicleError,
  UpdateApplicationVehicleUseCase,
  type VehicleDocumentFiles,
} from "@auth/onboarding/application/use-cases/manage-application-vehicles.use-cases";
import { OwnerOperatorIdCheckService } from "@auth/onboarding/application/services/owner-operator-id-check.service";
import { OnboardingVehicleCheckService } from "@auth/onboarding/application/services/onboarding-vehicle-check.service";
import { hashApplicationToken } from "@auth/onboarding/domain/onboarding-application.support";
import { OnboardingValidationError } from "@auth/onboarding/domain/onboarding-application.validation";
import { VehicleCheckRefusedError } from "@auth/onboarding/domain/onboarding-vehicle-check";
import type { StoredOnboardingApplication } from "@auth/onboarding/domain/onboarding-application.repository";

const TOKEN = "applicant-token";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const VEHICLE = { registrationNumber: "KJA-123 AB", vehicleType: "truck", make: "Toyota", model: "Hilux" };

const png = (tag: string) => {
  const buffer = Buffer.concat([PNG, Buffer.from(tag)]);
  return { originalname: `${tag}.png`, mimetype: "image/png", size: buffer.byteLength, buffer };
};

const papers = (tag = "a"): VehicleDocumentFiles => ({
  vehicle_license: png(`${tag}-licence`),
  proof_of_ownership: png(`${tag}-ownership`),
  roadworthiness_certificate: png(`${tag}-roadworthiness`),
});

function reading(plate = "KJA123AB"): DocumentExtraction {
  return {
    documentId: "doc",
    documentType: "vehicle_license",
    outcome: "extracted",
    fields: [
      { field: "registration_number", value: plate, confidence: 0.9 },
      { field: "owner_name", value: "JANE ADA DOE", confidence: 0.9 },
      { field: "expiry_date", value: "2099-01-31", confidence: 0.9 },
    ],
    engine: "rapidocr",
    engineVersion: "1",
    extractedAt: new Date(),
  };
}

describe("Adding a vehicle with its papers", () => {
  let applications: InMemoryOnboardingApplicationRepository;
  let duplicatesOn: boolean;
  let serviceUrl: string;
  let extract: ReturnType<typeof vi.fn>;
  let add: AddApplicationVehicleUseCase;
  let update: UpdateApplicationVehicleUseCase;

  beforeEach(async () => {
    applications = new InMemoryOnboardingApplicationRepository();
    duplicatesOn = true;
    serviceUrl = "";
    extract = vi.fn(async () => reading());
    let ids = 0;
    const idGenerator = { generate: () => `id-${++ids}` };
    const storage = { putObject: async ({ key }: { key: string }) => key, getObject: async () => PNG, deleteObject: vi.fn() } as unknown as EncryptedDocumentStore;
    const config = { get documentExtraction() { return { serviceUrl }; } } as unknown as AppConfigService;
    const duplicates = { enabled: async () => duplicatesOn } as unknown as DuplicateChecks;
    const getApplication = new GetOnboardingApplicationUseCase(applications);
    const upload = new UploadOnboardingApplicationDocumentUseCase(
      applications,
      storage,
      idGenerator,
      getApplication,
      new InMemoryIdentityClaimRepository(),
      new OwnerOperatorIdCheckService(config, { extract } as never, {} as never, new InMemoryOwnerOperatorIdCheckRepository(), idGenerator),
      new OnboardingVehicleCheckService(
        config,
        { extract } as never,
        { verifyVehicleRegistration: async () => ({ check: "vehicle_registration", verdict: "match", reference: "KJA123AB", summary: "", fields: [{ name: "Registered owner", expected: "Jane Ada Doe", actual: "Jane Ada Doe", matched: true }], provider: "qoreid", checkedAt: new Date() }) } as never,
        new InMemoryOnboardingVehicleCheckRepository(),
        idGenerator,
      ),
      undefined,
      duplicates,
    );
    add = new AddApplicationVehicleUseCase(applications, getApplication, idGenerator, upload, duplicates);
    update = new UpdateApplicationVehicleUseCase(applications, getApplication, upload, duplicates);
    const now = new Date();
    await applications.save({
      id: "app-1",
      reference: "APP-2026-AAAA",
      tokenHash: hashApplicationToken(TOKEN),
      applicantType: "owner_operator",
      organizationName: "Jane Ada Doe",
      businessEmail: "jane@example.com",
      organizationPhone: "+2348000000000",
      contactFullName: "Jane Ada Doe",
      status: "draft",
      stage: "application",
      createdAt: now,
      updatedAt: now,
    } as StoredOnboardingApplication);
  });

  const send = (files: VehicleDocumentFiles, vehicle: typeof VEHICLE = VEHICLE) =>
    add.execute({ applicationId: "app-1", applicationToken: TOKEN, vehicle, files });

  it.each([
    ["vehicle_license", "vehicleLicense"],
    ["proof_of_ownership", "proofOfOwnership"],
    ["roadworthiness_certificate", "roadworthiness"],
  ] as const)("refuses a vehicle without its %s and saves nothing", async (missing, field) => {
    const error = await send({ ...papers(), [missing]: undefined }).catch((e: Error) => e);

    expect(error).toBeInstanceOf(OnboardingValidationError);
    expect((error as OnboardingValidationError).field).toBe(field);
    expect(await applications.findVehiclesByApplicationId("app-1")).toHaveLength(0);
  });

  it("files all three papers against the new vehicle", async () => {
    const result = await send(papers());

    const [vehicle] = await applications.findVehiclesByApplicationId("app-1");
    const filed = (await applications.findDocumentsByApplicationId("app-1"))
      .filter((document) => document.vehicleId === vehicle!.id)
      .map((document) => document.documentType)
      .sort();
    expect(result.message).toBe("Vehicle added");
    expect(filed).toEqual(["proof_of_ownership", "roadworthiness_certificate", "vehicle_license"]);
  });

  it("answers every paper's check and keeps the vehicle when one is refused", async () => {
    serviceUrl = "http://doc-extractor";
    let calls = 0;
    extract.mockImplementation(async () => (++calls === 3 ? reading("LSR456XY") : reading()));

    const error = (await send(papers()).catch((e: Error) => e)) as VehicleCheckRefusedError;

    expect(error).toBeInstanceOf(VehicleCheckRefusedError);
    expect(error.field).toBe("roadworthiness_certificate");
    expect(error.vehicleChecks?.map((check) => [check.documentType, check.outcome])).toEqual([
      ["vehicle_license", "passed"],
      ["proof_of_ownership", "passed"],
      ["roadworthiness_certificate", "failed"],
    ]);
    expect(await applications.findVehiclesByApplicationId("app-1")).toHaveLength(1);
  });

  it("refuses the same plate twice while the duplicate checks are on", async () => {
    await send(papers("a"));

    await expect(send(papers("b"))).rejects.toBeInstanceOf(DuplicateVehicleError);
  });

  it("lets the same plate onto the application twice, added or edited, with the duplicate checks off", async () => {
    duplicatesOn = false;
    await send(papers("a"));
    await send(papers("b"));
    await send(papers("c"), { ...VEHICLE, registrationNumber: "LSR-456 XY" });
    const other = (await applications.findVehiclesByApplicationId("app-1")).find((vehicle) => vehicle.registrationNumber.startsWith("LSR"));

    await expect(
      update.execute({ applicationId: "app-1", applicationToken: TOKEN, vehicleId: other!.id, vehicle: VEHICLE }),
    ).resolves.toMatchObject({ message: "Vehicle updated" });
    expect(await applications.findVehiclesByApplicationId("app-1")).toHaveLength(3);
  });
});
