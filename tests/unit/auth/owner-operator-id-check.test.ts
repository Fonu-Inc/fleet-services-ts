import { ServiceUnavailableException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ObjectStorageService } from "@shared/object-storage";
import type { AppConfigService } from "@shared/config";
import type { DocumentExtraction, KybCheckResult } from "@auth/kyc";
import { personNamesMatch } from "@auth/kyc";
import { InMemoryIdentityClaimRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-identity-claim.repository";
import { InMemoryOnboardingApplicationRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-onboarding-application.repository";
import { InMemoryOwnerOperatorIdCheckRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-owner-operator-id-check.repository";
import { GetOnboardingApplicationUseCase } from "@auth/onboarding/application/use-cases/get-onboarding-application.use-case";
import { UploadOnboardingApplicationDocumentUseCase } from "@auth/onboarding/application/use-cases/upload-onboarding-application-document.use-case";
import { OwnerOperatorIdCheckService } from "@auth/onboarding/application/services/owner-operator-id-check.service";
import { OwnerOperatorIdChecksAdmin } from "@auth/onboarding/application/owner-operator-id-checks.admin";
import { AdminDevicePartnersUseCases } from "@auth/device-partner/application/admin-device-partners.use-cases";
import { onboardingVerificationRequest } from "@auth/onboarding/application/kyc-request";
import { hashApplicationToken } from "@auth/onboarding/domain/onboarding-application.support";
import { OnboardingValidationError } from "@auth/onboarding/domain/onboarding-application.validation";
import { ID_CHECK_MESSAGES, identityCleared } from "@auth/onboarding/domain/owner-operator-id-check";
import type { StoredOnboardingApplication } from "@auth/onboarding/domain/onboarding-application.repository";

const TOKEN = "applicant-token";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

function application(overrides: Partial<StoredOnboardingApplication> = {}): StoredOnboardingApplication {
  const now = new Date();
  return {
    id: "app-1",
    reference: "APP-2026-AAAA",
    tokenHash: hashApplicationToken(TOKEN),
    applicantType: "owner_operator",
    organizationName: "Jane Doe",
    businessEmail: "jane@example.com",
    organizationPhone: "+2348000000000",
    contactFullName: "Jane Ada Doe",
    contactRole: null,
    streetAddress: "Mazi Fedelis Street",
    city: "Abuja",
    state: "FCT",
    rcNumber: null,
    taxIdentificationNumber: null,
    identificationType: "nin",
    identificationNumber: null,
    m2mPlanCode: null,
    billingEmail: null,
    billingEmailVerifiedAt: null,
    emailVerifiedAt: null,
    phoneVerifiedAt: null,
    status: "draft",
    stage: "application",
    submittedAt: null,
    reviewedBy: null,
    reviewedAt: null,
    decisionReason: null,
    tenantId: null,
    setupLinkStatus: null,
    setupLinkSentAt: null,
    setupLinkError: null,
    setupLinkAttempts: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as StoredOnboardingApplication;
}

function extraction(fields: Record<string, [string, number]>, outcome: DocumentExtraction["outcome"] = "extracted"): DocumentExtraction {
  return {
    documentId: "doc-1",
    documentType: "identification_card",
    outcome,
    fields: Object.entries(fields).map(([field, [value, confidence]]) => ({ field, value, confidence })) as DocumentExtraction["fields"],
    engine: "paddleocr",
    engineVersion: "1",
    extractedAt: new Date(),
  };
}

function registryAnswer(verdict: KybCheckResult["verdict"], registryName = "Jane Ada Doe"): KybCheckResult {
  return {
    check: "identity",
    verdict,
    reference: "12345678901",
    summary: verdict === "unavailable" ? "No registry could answer this check." : "summary",
    fields: verdict === "match" || verdict === "mismatch"
      ? [{ name: "Name on the identification", expected: "Jane Ada Doe", actual: registryName, matched: verdict === "match" }]
      : [],
    provider: verdict === "unavailable" ? "none" : "qoreid",
    checkedAt: new Date(),
  };
}

const readable = () => extraction({ full_name: ["JANE ADA DOE", 0.95], identification_number: ["1234 5678 901", 0.9] });

describe("Owner-operator ID card check at upload", () => {
  let applications: InMemoryOnboardingApplicationRepository;
  let checks: InMemoryOwnerOperatorIdCheckRepository;
  let extract: ReturnType<typeof vi.fn>;
  let verifyIdentity: ReturnType<typeof vi.fn>;
  let serviceUrl: string;
  let upload: UploadOnboardingApplicationDocumentUseCase;

  beforeEach(async () => {
    applications = new InMemoryOnboardingApplicationRepository();
    checks = new InMemoryOwnerOperatorIdCheckRepository();
    extract = vi.fn(async () => readable());
    verifyIdentity = vi.fn(async () => registryAnswer("match"));
    serviceUrl = "http://doc-extractor";
    const storage = { putObject: async ({ key }: { key: string }) => key, deleteObject: async () => undefined } as unknown as ObjectStorageService;
    let ids = 0;
    const idGenerator = { generate: () => `id-${++ids}` };
    const service = new OwnerOperatorIdCheckService(
      { get documentExtraction() { return { serviceUrl }; } } as unknown as AppConfigService,
      { extract } as never,
      { verifyIdentity } as never,
      checks,
      idGenerator,
    );
    upload = new UploadOnboardingApplicationDocumentUseCase(
      applications,
      storage,
      idGenerator,
      new GetOnboardingApplicationUseCase(applications),
      new InMemoryIdentityClaimRepository(),
      service,
    );
    await applications.save(application());
  });

  const send = () => upload.execute({
    applicationId: "app-1",
    applicationToken: TOKEN,
    documentType: "identification_card",
    file: { originalname: "id.png", mimetype: "image/png", size: PNG.byteLength, buffer: PNG },
  });

  async function refusal(): Promise<Error> {
    const error = await send().then(() => null, (e: Error) => e);
    expect(error).not.toBeNull();
    return error as Error;
  }

  async function storedCard() {
    const docs = await applications.findDocumentsByApplicationId("app-1");
    return docs.find((d) => d.documentType === "identification_card");
  }

  it("refuses before storing anything when no ID type is chosen", async () => {
    await applications.save(application({ identificationType: null }));

    const error = await refusal();

    expect(error).toBeInstanceOf(OnboardingValidationError);
    expect(error.message).toBe(ID_CHECK_MESSAGES.type_missing);
    expect(extract).not.toHaveBeenCalled();
    expect(await storedCard()).toBeUndefined();
  });

  it("refuses an unreadable card, keeps the file rejected and records the attempt", async () => {
    extract.mockResolvedValue(extraction({ full_name: ["JANE ADA DOE", 0.3], identification_number: ["12345678901", 0.9] }));

    const error = await refusal();

    expect(error).toBeInstanceOf(OnboardingValidationError);
    expect(error.message).toBe("We couldn't read your ID card clearly. Upload a sharper scan or photo.");
    expect(verifyIdentity).not.toHaveBeenCalled();
    const card = await storedCard();
    expect(card?.status).toBe("rejected");
    expect(card?.rejectionReason).toBe(error.message);
    const check = await checks.latestForApplication("app-1");
    expect(check).toMatchObject({ outcome: "failed", reason: "unreadable", documentId: card?.id });
  });

  it("refuses with the unreadable message and records it when the reader is not configured", async () => {
    serviceUrl = "";

    const error = await refusal();

    expect(error.message).toBe(ID_CHECK_MESSAGES.unreadable);
    expect(extract).not.toHaveBeenCalled();
    expect(await checks.latestForApplication("app-1")).toMatchObject({ reason: "reader_not_configured", summary: "Document reader not configured." });
  });

  it("compares the name on the card first and never calls the provider on a mismatch", async () => {
    extract.mockResolvedValue(extraction({ full_name: ["Jane Doe", 0.95], identification_number: ["12345678901", 0.9] }));

    const error = await refusal();

    expect(error).toBeInstanceOf(OnboardingValidationError);
    expect(error.message).toBe("The name on your ID card doesn't match the name on your application.");
    expect(verifyIdentity).not.toHaveBeenCalled();
    expect(await checks.latestForApplication("app-1")).toMatchObject({
      reason: "name_mismatch",
      cardName: "Jane Doe",
      applicantName: "Jane Ada Doe",
    });
  });

  it("treats a different word order as a mismatch", async () => {
    extract.mockResolvedValue(extraction({ full_name: ["Doe Jane Ada", 0.95], identification_number: ["12345678901", 0.9] }));

    await refusal();

    expect(verifyIdentity).not.toHaveBeenCalled();
  });

  it("refuses when the registry holds a different name", async () => {
    verifyIdentity.mockResolvedValue(registryAnswer("mismatch", "Janet Doe"));

    const error = await refusal();

    expect(error.message).toBe(ID_CHECK_MESSAGES.registry_mismatch);
    expect(verifyIdentity).toHaveBeenCalledWith(
      { identificationType: "nin", identificationNumber: "12345678901", contactFullName: "Jane Ada Doe" },
      { subjectType: "application", subjectId: "app-1" },
    );
    expect(await checks.latestForApplication("app-1")).toMatchObject({ reason: "registry_mismatch", registryName: "Janet Doe", provider: "qoreid" });
  });

  it("refuses when the registry has no record of the number", async () => {
    verifyIdentity.mockResolvedValue(registryAnswer("not_found"));

    const error = await refusal();

    expect(error.message).toBe(ID_CHECK_MESSAGES.registry_not_found);
    expect(await checks.latestForApplication("app-1")).toMatchObject({ reason: "registry_not_found" });
  });

  it("asks the applicant to try again shortly when no provider answers, and records it", async () => {
    verifyIdentity.mockResolvedValue(registryAnswer("unavailable"));

    const error = await refusal();

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error.message).toBe("We couldn't check your ID card right now. Try again shortly.");
    expect((await storedCard())?.status).toBe("rejected");
    expect(await checks.latestForApplication("app-1")).toMatchObject({ reason: "provider_unavailable", provider: null });
  });

  it("passes, keeps the card pending, stores the number and clears identity for the submit-time checks", async () => {
    const result = await send();

    expect(result.status).toBe(true);
    expect((await storedCard())?.status).toBe("pending");
    const stored = await applications.findById("app-1");
    expect(stored?.identificationNumber).toBe("12345678901");
    const check = await checks.latestForApplication("app-1");
    expect(check).toMatchObject({ outcome: "passed", reason: null, identificationNumber: "*******8901" });
    expect(check?.steps.map((s) => s.verdict)).toEqual(["passed", "passed", "passed"]);
    expect(identityCleared(check, stored!)).toBe(true);

    const request = onboardingVerificationRequest(stored!, await applications.findDocumentsByApplicationId("app-1"), [], true);
    expect(request.checks).toEqual(["vehicle_registration"]);
    expect(request.identificationDocument).toBeNull();
  });

  it("no longer counts a pass once the applicant's name changes", async () => {
    await send();
    const check = await checks.latestForApplication("app-1");

    expect(identityCleared(check, application({ contactFullName: "Jane Doe" }))).toBe(false);
  });

  it("does not check documents other than an owner operator's ID card", async () => {
    await applications.save(application({ applicantType: "enterprise" }));

    await send();

    expect(extract).not.toHaveBeenCalled();
  });
});

describe("Person name comparison", () => {
  it("ignores case, accents, punctuation and spacing but not words or order", () => {
    expect(personNamesMatch("Chidinma  Adébáyọ̀-Okafor", "CHIDINMA ADEBAYO OKAFOR")).toBe(true);
    expect(personNamesMatch("Jane Doe", "Doe Jane")).toBe(false);
    expect(personNamesMatch("Arne Logistics Ltd", "Arne Logistics")).toBe(false);
    expect(personNamesMatch("Jane Doe", null)).toBe(false);
  });
});

describe("Owner-operator failures on the admin KYC review", () => {
  async function seeded() {
    const checks = new InMemoryOwnerOperatorIdCheckRepository();
    const applications = new InMemoryOnboardingApplicationRepository();
    const base = {
      applicationId: "app-1", documentId: "doc-1", applicationReference: "APP-2026-AAAA", identificationType: "nin",
      identificationNumber: "*******8901", applicantName: "Jane Ada Doe", registryName: null, provider: null,
      email: "jane@example.com", phone: "+2348000000000", verifiedBy: null, verifiedAt: null,
    };
    await checks.save({
      ...base, id: "chk-old", outcome: "failed", reason: "name_mismatch", cardName: "Jane Doe",
      summary: 'The card reads "Jane Doe", the application says "Jane Ada Doe".',
      steps: [
        { step: "ocr", verdict: "passed", summary: "read", provider: "paddleocr" },
        { step: "name_match", verdict: "failed", summary: "mismatch", provider: null },
      ],
      createdAt: new Date("2026-12-01T10:00:00Z"),
    });
    await checks.save({
      ...base, id: "chk-new", outcome: "failed", reason: "registry_not_found", cardName: "Jane Ada Doe",
      summary: "No record is held for this identification number.", steps: [],
      createdAt: new Date("2026-12-02T10:00:00Z"),
    });
    await checks.save({ ...base, id: "chk-pass", applicationId: "app-2", outcome: "passed", reason: null, cardName: "x", summary: "ok", steps: [], createdAt: new Date("2026-12-03T10:00:00Z") });
    return { checks, applications, admin: new OwnerOperatorIdChecksAdmin(checks, applications) };
  }

  it("lists failures only, newest first, as Failed rows with the reasons and both names", async () => {
    const { admin } = await seeded();

    const found = await admin.list({}, 10);

    expect(found.items.map((i) => i.subjectId)).toEqual(["chk-new", "chk-old"]);
    expect(found.items[1]).toMatchObject({
      subjectType: "owner_operator",
      name: "Jane Ada Doe",
      email: "jane@example.com",
      status: "rejected",
      failed: true,
      decidedBy: { kind: "system" },
      decisionReason: 'Name on the ID card does not match the application. The card reads "Jane Doe", the application says "Jane Ada Doe".',
      checks: [
        { check: "ocr", label: "ID card read", verdict: "passed" },
        { check: "name_match", label: "Name on the ID card", verdict: "failed" },
      ],
      ownerOperator: { applicationId: "app-1", documentId: "doc-1", cardName: "Jane Doe", applicantName: "Jane Ada Doe", reason: "name_mismatch" },
    });
    expect(found.failed).toBe(2);
  });

  it("lets an admin verify the newest failure only, and records who", async () => {
    const { admin, checks } = await seeded();

    expect((await admin.verify("chk-old", { id: "a1", email: "admin@fonu.ng" })).kind).toBe("superseded");
    const result = await admin.verify("chk-new", { id: "a1", email: "admin@fonu.ng" });

    expect(result.kind).toBe("verified");
    const stored = await checks.findById("chk-new");
    expect(stored?.verifiedBy).toEqual({ id: "a1", email: "admin@fonu.ng" });
    expect(identityCleared(stored, application())).toBe(true);
    const listed = await admin.list({ statuses: ["verified"] }, 10);
    expect(listed.items.map((i) => [i.subjectId, i.status, i.decidedBy])).toEqual([
      ["chk-new", "verified", { kind: "admin", id: "a1", email: "admin@fonu.ng" }],
    ]);
  });

  it("merges owner-operator failures into the partner and installer list by date", async () => {
    const { admin } = await seeded();
    const repo = {
      kycSubmissions: vi.fn(async () => ({
        summary: { total: 1, verifying: 0, manual_review: 1, verified: 0, rejected: 0, failed: 0 },
        total: 1,
        items: [{
          kyc: {
            subjectType: "installer", subjectId: "inst-1", status: "manual_review", fields: {}, documents: {},
            submittedAt: new Date("2026-12-01T12:00:00Z"), verifiedAt: null, decisionReason: null, checks: [],
            decidedBy: null, decidedAt: null, updatedAt: new Date(),
          },
          name: "Ike Installer", email: "ike@example.com", phone: null, partner: null,
        }],
      })),
    };
    const uc = new AdminDevicePartnersUseCases(...(Array(20).fill(null) as []));
    Object.assign(uc, { repo, ownerOperators: admin });
    vi.spyOn(uc as never, "staff").mockResolvedValue({ id: "a1" } as never);

    const page = await uc.kycSubmissions("token", { page: 1, limit: 20 });

    expect(page.items.map((i) => `${i.subjectType}:${i.subjectId}`)).toEqual([
      "owner_operator:chk-new",
      "installer:inst-1",
      "owner_operator:chk-old",
    ]);
    expect(page.total).toBe(3);
    expect(page.summary).toMatchObject({ total: 3, failed: 2, rejected: 2, manual_review: 1 });

    const owners = await uc.kycSubmissions("token", { subjectType: "owner_operator", page: 1, limit: 20 });
    expect(owners.items).toHaveLength(2);
    expect(repo.kycSubmissions).toHaveBeenCalledTimes(1);
  });
});
