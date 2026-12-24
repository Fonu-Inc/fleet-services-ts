import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EncryptedDocumentStore } from "../../../apps/auth/src/encrypted-document-store";
import type { AppConfigService } from "@shared/config";
import type { DocumentExtraction, KybCheckResult } from "@auth/kyc";
import { NO_REGISTRY_FOR_CHECK, personNamesMatch } from "@auth/kyc";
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
import { ID_CHECK_MESSAGES, IdCheckRefusedError, identityCleared } from "@auth/onboarding/domain/owner-operator-id-check";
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
  let deleteObject: ReturnType<typeof vi.fn>;
  let upload: UploadOnboardingApplicationDocumentUseCase;
  let claims: InMemoryIdentityClaimRepository;

  beforeEach(async () => {
    applications = new InMemoryOnboardingApplicationRepository();
    claims = new InMemoryIdentityClaimRepository();
    checks = new InMemoryOwnerOperatorIdCheckRepository();
    extract = vi.fn(async () => readable());
    verifyIdentity = vi.fn(async () => registryAnswer("match"));
    serviceUrl = "http://doc-extractor";
    deleteObject = vi.fn(async () => undefined);
    const storage = { putObject: async ({ key }: { key: string }) => key, deleteObject } as unknown as EncryptedDocumentStore;
    let ids = 0;
    const idGenerator = { generate: () => `id-${++ids}` };
    const service = new OwnerOperatorIdCheckService(
      { get documentExtraction() { return { serviceUrl }; } } as unknown as AppConfigService,
      { extract } as never,
      { verifyIdentity } as never,
      checks,
      idGenerator,
      undefined,
      claims,
      applications,
    );
    upload = new UploadOnboardingApplicationDocumentUseCase(
      applications,
      storage,
      idGenerator,
      new GetOnboardingApplicationUseCase(applications),
      claims,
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

  it("refuses an ID number another live application holds before the name match or the registry", async () => {
    await applications.save(application({ id: "app-2", contactFullName: "Someone Else Entirely", status: "submitted" }));
    await claims.replaceForApplication("app-2", [{ claimType: "identification_number", claimValue: "12345678901" }]);

    const error = await refusal();

    expect(error.message).toBe(ID_CHECK_MESSAGES.duplicate_id);
    expect(verifyIdentity).not.toHaveBeenCalled();
    expect((await storedCard())?.status).toBe("rejected");
    expect(await checks.latestForApplication("app-1")).toMatchObject({ outcome: "failed", reason: "duplicate_id" });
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

    expect(error).toBeInstanceOf(IdCheckRefusedError);
    expect((error as IdCheckRefusedError).unavailable).toBe(true);
    expect(error.message).toBe("We couldn't check your ID card right now. Try again shortly.");
    expect((await storedCard())?.status).toBe("rejected");
    expect(await checks.latestForApplication("app-1")).toMatchObject({ reason: "provider_unavailable", provider: null });
  });

  it("passes, approves the card as the system, stores the number and clears identity for the submit-time checks", async () => {
    const result = await send();

    expect(result.status).toBe(true);
    expect(await storedCard()).toMatchObject({ status: "approved", reviewedBy: "system", rejectionReason: null });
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

  it("sends the step verdicts and the message with a refusal", async () => {
    extract.mockResolvedValue(extraction({ full_name: ["Jane Doe", 0.95], identification_number: ["12345678901", 0.9] }));

    const error = await refusal();

    expect(error).toBeInstanceOf(IdCheckRefusedError);
    expect((error as IdCheckRefusedError).unavailable).toBe(false);
    expect((error as IdCheckRefusedError).idCheck).toEqual({
      outcome: "failed",
      reason: "name_mismatch",
      message: ID_CHECK_MESSAGES.name_mismatch,
      steps: { read: "passed", name: "failed", registry: "not_run" },
    });
  });

  it("marks a refusal for a registry outage as unavailable", async () => {
    verifyIdentity.mockResolvedValue(registryAnswer("unavailable"));

    const error = await refusal();

    expect(error).toBeInstanceOf(IdCheckRefusedError);
    expect((error as IdCheckRefusedError).unavailable).toBe(true);
    expect((error as IdCheckRefusedError).idCheck.steps).toEqual({ read: "passed", name: "passed", registry: "unavailable" });
  });

  it("sends the step verdicts with a pass", async () => {
    const result = await send();

    expect(result.idCheck).toEqual({
      outcome: "passed",
      reason: null,
      message: "Identity confirmed.",
      steps: { read: "passed", name: "passed", registry: "passed" },
    });
  });

  it("checks an international passport at the registry", async () => {
    await applications.save(application({ identificationType: "passport" }));

    await send();

    expect(verifyIdentity).toHaveBeenCalledWith(
      expect.objectContaining({ identificationType: "passport" }),
      expect.anything(),
    );
    expect(await checks.latestForApplication("app-1")).toMatchObject({ outcome: "passed", identificationType: "passport" });
  });

  it("sends a voter's card to an admin after the read and name check, without asking a registry", async () => {
    await applications.save(application({ identificationType: "voters_card" }));

    const result = await send();

    expect(verifyIdentity).not.toHaveBeenCalled();
    expect(result.idCheck).toEqual({
      outcome: "review",
      reason: "registry_unsupported",
      message: ID_CHECK_MESSAGES.registry_unsupported,
      steps: { read: "passed", name: "passed", registry: "review" },
    });
    const card = await storedCard();
    expect(card).toMatchObject({ status: "pending", rejectionReason: ID_CHECK_MESSAGES.registry_unsupported });
    const check = await checks.latestForApplication("app-1");
    expect(check).toMatchObject({ outcome: "review", reason: "registry_unsupported", identificationType: "voters_card" });
    expect(identityCleared(check, (await applications.findById("app-1"))!)).toBe(false);
  });

  it("still refuses a voter's card whose name does not match", async () => {
    await applications.save(application({ identificationType: "voters_card" }));
    extract.mockResolvedValue(extraction({ full_name: ["Jane Doe", 0.95], identification_number: ["90F5B1234567890172", 0.9] }));

    const error = await refusal();

    expect(error.message).toBe(ID_CHECK_MESSAGES.name_mismatch);
    expect(await checks.latestForApplication("app-1")).toMatchObject({ outcome: "failed", reason: "name_mismatch" });
  });

  it("sends the card to an admin when no registry is configured for its type", async () => {
    verifyIdentity.mockResolvedValue({ ...registryAnswer("unavailable"), summary: NO_REGISTRY_FOR_CHECK });

    const result = await send();

    expect(result.idCheck?.outcome).toBe("review");
    expect(await checks.latestForApplication("app-1")).toMatchObject({ outcome: "review", reason: "registry_unsupported" });
  });

  it("keeps each attempt's file when the ID card is replaced", async () => {
    extract.mockResolvedValue(extraction({ full_name: ["Jane Doe", 0.95], identification_number: ["12345678901", 0.9] }));
    await refusal();
    const first = await checks.latestForApplication("app-1");
    extract.mockResolvedValue(readable());

    await send();

    const second = await checks.latestForApplication("app-1");
    expect(first?.fileKey).toBeTruthy();
    expect(second?.fileKey).toBeTruthy();
    expect(second?.fileKey).not.toBe(first?.fileKey);
    expect(deleteObject).not.toHaveBeenCalled();
  });

  it("does not check documents other than an owner operator's ID card", async () => {
    await applications.save(application({ applicantType: "enterprise" }));

    await send();

    expect(extract).not.toHaveBeenCalled();
  });

  describe("by role, when the card and the application both give the parts", () => {
    const byRole = { contactFullName: "Victor Chukwunweike Akaaha", contactFirstName: "Victor", contactMiddleName: "Chukwunweike", contactLastName: "Akaaha" };
    const card = (surname: string, first: string, middle: [string | null, number] | null) => extraction({
      full_name: [[first, middle?.[0], surname].filter(Boolean).join(" "), 0.9],
      surname: [surname, 0.9],
      first_name: [first, 0.9],
      ...(middle ? { middle_name: middle as [string, number] } : {}),
      identification_number: ["12345678901", 0.9],
    });

    beforeEach(async () => {
      await applications.save(application(byRole));
    });

    it("passes the same parts in the same roles, ignoring case and accents, and sends the parts to the registry", async () => {
      extract.mockResolvedValue(card("AKAAHA", "VICTOR", ["CHUKWÚNWEIKE", 0.9]));

      await send();

      expect(verifyIdentity).toHaveBeenCalledWith(
        expect.objectContaining({ contactNameParts: { first: "Victor", middle: "Chukwunweike", last: "Akaaha" } }),
        expect.anything(),
      );
    });

    it("refuses a middle name the card prints as the first name, and says which part", async () => {
      extract.mockResolvedValue(card("AKAAHA", "CHUKWUNWEIKE", ["VICTOR", 0.9]));

      const error = await refusal();

      expect(error.message).toBe("The first name on your ID card is CHUKWUNWEIKE; your application says Victor.");
      expect(verifyIdentity).not.toHaveBeenCalled();
      expect((await storedCard())?.rejectionReason).toBe(error.message);
    });

    it("refuses a surname typed in the middle", async () => {
      await applications.save(application({ ...byRole, contactMiddleName: "Akaaha", contactLastName: "Chukwunweike" }));
      extract.mockResolvedValue(card("AKAAHA", "VICTOR", ["CHUKWUNWEIKE", 0.9]));

      const error = await refusal();

      expect(error.message).toBe("The surname on your ID card is AKAAHA; your application says Chukwunweike.");
    });

    it("refuses a middle name the card says it doesn't have", async () => {
      extract.mockResolvedValue(card("AKAAHA", "VICTOR", [null, 0.9]));

      const error = await refusal();

      expect(error.message).toBe("Your ID card shows no middle name; your application says Chukwunweike.");
    });

    it("refuses a middle name missing from the application", async () => {
      await applications.save(application({ ...byRole, contactFullName: "Victor Akaaha", contactMiddleName: null }));
      extract.mockResolvedValue(card("AKAAHA", "VICTOR", ["CHUKWUNWEIKE", 0.9]));

      const error = await refusal();

      expect(error.message).toBe("The middle name on your ID card is CHUKWUNWEIKE; your application has none.");
    });

    it("compares surname and first name only when the card has no middle-name label", async () => {
      extract.mockResolvedValue(card("AKAAHA", "VICTOR", [null, 0]));

      const result = await send();

      expect(result.status).toBe(true);
    });

    it("falls back to the ordered full name when the card gives one name line", async () => {
      extract.mockResolvedValue(extraction({ full_name: ["CHUKWUNWEIKE VICTOR AKAAHA", 0.9], identification_number: ["12345678901", 0.9] }));

      const error = await refusal();

      expect(error.message).toBe(ID_CHECK_MESSAGES.name_mismatch);
    });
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

describe("Owner operators on the admin KYC review", () => {
  const storage = {
    createPresignedDownloadUrl: vi.fn(async ({ key }: { key: string }) => `https://files.test/${key}`),
  } as unknown as EncryptedDocumentStore;

  async function seeded() {
    const checks = new InMemoryOwnerOperatorIdCheckRepository();
    const applications = new InMemoryOnboardingApplicationRepository();
    const base = {
      applicationId: "app-1", documentId: "doc-1", applicationReference: "APP-2026-AAAA", identificationType: "nin",
      identificationNumber: "*******8901", applicantName: "Jane Ada Doe", registryName: null, provider: null,
      fileKey: null, fileName: null, mimeType: null,
      email: "jane@example.com", phone: "+2348000000000", verifiedBy: null, verifiedAt: null,
    };
    await checks.save({
      ...base, id: "chk-old", outcome: "failed", reason: "name_mismatch", cardName: "Jane Doe",
      summary: 'The card reads "Jane Doe", the application says "Jane Ada Doe".',
      steps: [
        { step: "ocr", verdict: "passed", summary: "read", provider: "paddleocr" },
        { step: "name_match", verdict: "failed", summary: "mismatch", provider: null },
      ],
      fileKey: "auth/onboarding-applications/app-1/identification_card-old.png", fileName: "old.png", mimeType: "image/png",
      createdAt: new Date("2026-12-01T10:00:00Z"),
    });
    await checks.save({
      ...base, id: "chk-new", outcome: "failed", reason: "registry_not_found", cardName: "Jane Ada Doe",
      summary: "No record is held for this identification number.", steps: [],
      createdAt: new Date("2026-12-02T10:00:00Z"),
    });
    await checks.save({ ...base, id: "chk-pass", applicationId: "app-2", outcome: "passed", reason: null, cardName: "x", summary: "ok", steps: [], createdAt: new Date("2026-12-03T10:00:00Z") });
    await checks.save({
      ...base, id: "chk-review", applicationId: "app-3", applicationReference: "APP-2026-CCCC", applicantName: "Musa Bello",
      email: "musa@example.com", identificationType: "voters_card", outcome: "review", reason: "registry_unsupported",
      cardName: "Musa Bello", summary: "No registry checks this ID type.", steps: [],
      createdAt: new Date("2026-12-04T10:00:00Z"),
    });
    return { checks, applications, admin: new OwnerOperatorIdChecksAdmin(checks, applications, storage) };
  }

  it("lists one row per applicant with the latest attempt, the attempt count and every attempt newest first", async () => {
    const { admin } = await seeded();

    const found = await admin.list({}, 10);

    expect(found.items.map((i) => i.subjectId)).toEqual(["app-3", "app-1"]);
    const jane = found.items[1];
    expect(jane).toMatchObject({
      subjectType: "owner_operator",
      name: "Jane Ada Doe",
      email: "jane@example.com",
      status: "rejected",
      failed: true,
      submittedAt: "2026-12-02T10:00:00.000Z",
      decidedBy: { kind: "system" },
      decisionReason: "ID number not found at the registry. No record is held for this identification number.",
      ownerOperator: { applicationId: "app-1", latestCheckId: "chk-new", attemptCount: 2, reason: "registry_not_found" },
    });
    expect(jane.ownerOperator.attempts.map((a) => [a.id, a.reason, a.hasFile])).toEqual([
      ["chk-new", "registry_not_found", false],
      ["chk-old", "name_mismatch", true],
    ]);
    expect(jane.ownerOperator.attempts[1]).toMatchObject({ cardName: "Jane Doe", reasonLabel: "Name on the ID card does not match the application" });
    expect(found.total).toBe(2);
    expect(found.counts).toEqual({ failed: 1, manual_review: 1, verified: 0 });
  });

  it("shows a card no registry checks as Under Review, decided by nobody yet", async () => {
    const { admin } = await seeded();

    const found = await admin.list({ statuses: ["manual_review"] }, 10);

    expect(found.items).toHaveLength(1);
    expect(found.items[0]).toMatchObject({
      subjectId: "app-3",
      status: "manual_review",
      failed: false,
      decidedBy: null,
      decidedAt: null,
      ownerOperator: { identificationType: "voters_card", attemptCount: 1, reasonLabel: "No registry checks this ID type" },
    });
  });

  it("filters on the latest attempt and counts applicants, not attempts", async () => {
    const { admin } = await seeded();

    expect((await admin.list({ statuses: ["failed"] }, 10)).items.map((i) => i.subjectId)).toEqual(["app-1"]);
    expect((await admin.list({ statuses: ["rejected"] }, 10)).items.map((i) => i.subjectId)).toEqual(["app-1"]);
    expect((await admin.list({ q: "musa" }, 10)).items.map((i) => i.subjectId)).toEqual(["app-3"]);
    expect((await admin.list({ to: new Date("2026-12-01T23:00:00Z") }, 10)).items).toHaveLength(0);
  });

  it("lists an applicant whose latest attempt passed after a failure as Approved by the system", async () => {
    const { admin, checks } = await seeded();
    const old = await checks.findById("chk-new");
    await checks.save({ ...old!, id: "chk-later", outcome: "passed", reason: null, summary: "ok", createdAt: new Date("2026-12-05T10:00:00Z") });

    const found = await admin.list({ statuses: ["verified"] }, 10);

    expect(found.items.map((i) => [i.subjectId, i.status, i.decidedBy, i.ownerOperator.attemptCount])).toEqual([
      ["app-1", "verified", { kind: "system" }, 3],
    ]);
    expect(found.counts).toEqual({ failed: 0, manual_review: 1, verified: 1 });
  });

  it("lets an admin verify the latest attempt only, and records who", async () => {
    const { admin, checks } = await seeded();

    expect((await admin.verify("chk-old", { id: "a1", email: "admin@fonu.ng" })).kind).toBe("superseded");
    const result = await admin.verify("chk-new", { id: "a1", email: "admin@fonu.ng" });

    expect(result.kind).toBe("verified");
    if (result.kind === "verified") expect(result.item).toMatchObject({ subjectId: "app-1", status: "verified", ownerOperator: { attemptCount: 2 } });
    const stored = await checks.findById("chk-new");
    expect(stored?.verifiedBy).toEqual({ id: "a1", email: "admin@fonu.ng" });
    expect(identityCleared(stored, application())).toBe(true);
    const listed = await admin.list({ statuses: ["verified"] }, 10);
    expect(listed.items.map((i) => [i.subjectId, i.status, i.decidedBy])).toEqual([
      ["app-1", "verified", { kind: "admin", id: "a1", email: "admin@fonu.ng" }],
    ]);
  });

  it("lets an admin verify a card that waits for review", async () => {
    const { admin, checks } = await seeded();

    const result = await admin.verify("chk-review", { id: "a1", email: "admin@fonu.ng" });

    expect(result.kind).toBe("verified");
    expect(identityCleared(await checks.findById("chk-review"), application({ id: "app-3", contactFullName: "Musa Bello", identificationType: "voters_card" }))).toBe(true);
  });

  it("links each attempt to its own file", async () => {
    const { admin } = await seeded();

    expect(await admin.fileLink("chk-old")).toEqual({ url: "https://files.test/auth/onboarding-applications/app-1/identification_card-old.png" });
    expect(await admin.fileLink("missing")).toBeNull();
  });

  it("merges owner operators into the partner and installer list by date, one row each", async () => {
    const { admin } = await seeded();
    const repo = {
      kycSubmissions: vi.fn(async () => ({
        summary: { total: 1, verifying: 0, manual_review: 1, verified: 0, rejected: 0, failed: 0 },
        total: 1,
        items: [{
          kyc: {
            subjectType: "installer", subjectId: "inst-1", status: "manual_review", fields: {}, documents: {},
            submittedAt: new Date("2026-12-03T12:00:00Z"), verifiedAt: null, decisionReason: null, checks: [],
            decidedBy: null, decidedAt: null, updatedAt: new Date(),
          },
          name: "Ike Installer", email: "ike@example.com", phone: null, partner: null,
        }],
      })),
    };
    const uc = new AdminDevicePartnersUseCases(...(Array(16).fill(null) as ConstructorParameters<typeof AdminDevicePartnersUseCases>));
    Object.assign(uc, { repo, ownerOperators: admin, kyc: { livenessViews: async () => new Map() } });
    vi.spyOn(uc as never, "staff").mockResolvedValue({ id: "a1" } as never);

    const page = await uc.kycSubmissions("token", { page: 1, limit: 20 });

    expect(page.items.map((i) => `${i.subjectType}:${i.subjectId}`)).toEqual([
      "owner_operator:app-3",
      "installer:inst-1",
      "owner_operator:app-1",
    ]);
    expect(page.total).toBe(3);
    expect(page.summary).toMatchObject({ total: 3, failed: 1, rejected: 1, manual_review: 2, verified: 0 });

    const owners = await uc.kycSubmissions("token", { subjectType: "owner_operator", page: 1, limit: 20 });
    expect(owners.items).toHaveLength(2);
    expect(repo.kycSubmissions).toHaveBeenCalledTimes(1);
  });
});
