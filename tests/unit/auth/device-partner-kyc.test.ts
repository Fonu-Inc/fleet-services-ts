import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfigService } from "@shared/config";
import type {
  KycResultListener,
  KycResultListeners,
  KycStoredCheckResult,
  KycVerification,
  KycVerificationRequest,
  KycVerifications,
} from "@auth/kyc";
import type { InstallerRepository } from "@auth/installation/domain/installer.repository";
import type { KycVerdict, StoredKyc } from "@auth/device-partner/domain/kyc";
import type { DevicePartnerRepository } from "@auth/device-partner/infrastructure/device-partner.repository";
import {
  askedFor,
  kycVerdictOf,
  kycVerificationRequestOf,
} from "@auth/device-partner/application/kyc-verification-request";
import { EngineKycVerifier } from "@auth/device-partner/infrastructure/engine-kyc-verifier";
import { DevicePartnerKycListener } from "@auth/device-partner/application/device-partner-kyc.listener";
import { DevicePartnerKycSweep } from "@auth/device-partner/infrastructure/device-partner-kyc.sweep";
import { KycService } from "@auth/device-partner/application/kyc.service";

const NOW = new Date("2026-12-10T10:00:00Z");

const PARTNER = { companyName: "Arne Ltd", contactName: "Jane Doe", cacNumber: "RC123456", tin: "12345678" };
const CONTACT = { contactFirstName: "Jane", contactMiddleName: "Ada", contactLastName: "Doe", contactIdType: "nin", contactIdNumber: "12345678901" };
const INSTALLER = { firstName: "John", middleName: "Ade", lastName: "Doe", idType: "international_passport", idNumber: "A1234567" };
const DOC = { key: "system/kyc/installers/sub-1/id_copy-1.jpg", fileName: "id.jpg", mimeType: "image/jpeg", size: 10, uploadedAt: NOW.toISOString() };

function record(subjectType: StoredKyc["subjectType"], fields: Record<string, unknown>, extra: Partial<StoredKyc> = {}): StoredKyc {
  return {
    subjectType, subjectId: "sub-1", status: "verifying", fields, documents: {},
    submittedAt: NOW, verifiedAt: null, decisionReason: null, checks: [], decidedBy: null, decidedAt: null,
    updatedAt: NOW, ...extra,
  };
}

function requestOf(r: StoredKyc): KycVerificationRequest {
  const asked = kycVerificationRequestOf(r);
  if (!("request" in asked)) throw new Error("expected a request");
  return asked.request;
}

/** A verification row as the engine would hold it for this request. */
function verification(request: KycVerificationRequest, overrides: Partial<KycVerification> = {}): KycVerification {
  return {
    id: "verification-1",
    subjectType: request.subjectType,
    subjectId: request.subjectId,
    idempotencyKey: "key-1",
    checks: request.checks,
    organizationName: request.organizationName ?? null,
    contactFullName: request.contactFullName ?? null,
    rcNumber: request.rcNumber ?? null,
    taxIdentificationNumber: request.taxIdentificationNumber ?? null,
    identificationType: request.identificationType ?? null,
    identificationNumber: request.identificationNumber ? { value: request.identificationNumber, source: "form" } : null,
    vehicles: [],
    identificationDocument: request.identificationDocument ?? null,
    ocrOutcome: "not_needed",
    contradiction: null,
    state: "passed",
    attempts: 1,
    nextAttemptAt: null,
    leaseUntil: null,
    finalStateSavedAt: NOW,
    deliveredAt: null,
    deliveryAttempts: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function result(check: KycStoredCheckResult["check"], verdict: KycStoredCheckResult["verdict"]): KycStoredCheckResult {
  return {
    id: `result-${check}`, verificationId: "verification-1", check, verdict, provider: "qoreid",
    reference: "x", summary: "registry says Jane Roe", failureReason: null, checkedAt: NOW,
  };
}

const config = () => ({ persistence: { backend: "in-memory" } }) as unknown as AppConfigService;
const gate = (mode: "checks" | "pass" | "unavailable" = "checks") =>
  ({ mode: async () => mode, assertAvailable: async () => undefined }) as never;

function engine() {
  const started: KycVerificationRequest[] = [];
  const kick = vi.fn();
  const start = vi.fn(async (request: KycVerificationRequest) => {
    started.push(request);
    return verification(request, { id: `verification-${started.length + 1}`, state: "queued", finalStateSavedAt: null });
  });
  const latestForSubject = vi.fn(async (): Promise<KycVerification | null> => null);
  return { started, kick, start, latestForSubject, verifications: { start, kick, latestForSubject } as unknown as KycVerifications };
}

describe("device partner KYC request", () => {
  it("checks a partner's CAC and TIN from the form, without reading a document", () => {
    const request = requestOf(record("partner", PARTNER, {
      documents: { certificate_of_incorporation: { ...DOC, key: "cert.pdf", mimeType: "application/pdf" } },
    }));

    expect(request).toMatchObject({
      subjectType: "partner",
      checks: ["cac_registration", "tax_identification"],
      organizationName: "Arne Ltd",
      rcNumber: "RC123456",
      taxIdentificationNumber: "12345678",
    });
    // The form has every number, so nothing is read with OCR.
    expect(request.identificationDocument ?? null).toBeNull();
    // No contact ID on this form, so no identity check is asked for.
    expect(request.checks).not.toContain("identity");
  });

  it("checks the partner's contact person's ID under their full name", () => {
    const request = requestOf(record("partner", { ...PARTNER, ...CONTACT }));

    expect(request).toMatchObject({
      checks: ["cac_registration", "tax_identification", "identity"],
      contactFullName: "Jane Ada Doe",
      identificationType: "nin",
      identificationNumber: "12345678901",
    });
  });

  it("still checks the company when the contact's ID type has no registry", () => {
    expect(requestOf(record("partner", { ...PARTNER, ...CONTACT, contactIdType: "voters_card" })).checks)
      .toEqual(["cac_registration", "tax_identification"]);
  });

  it("skips the TIN check when the partner gave none", () => {
    expect(requestOf(record("partner", { ...PARTNER, tin: null })).checks).toEqual(["cac_registration"]);
  });

  it("checks an installer's ID under their full name and maps the passport type", () => {
    const request = requestOf(record("installer", INSTALLER, { documents: { id_copy: DOC } }));

    expect(request).toMatchObject({
      subjectType: "installer",
      checks: ["identity"],
      identificationType: "passport",
      identificationNumber: "A1234567",
      contactFullName: "John Ade Doe",
    });
    expect(request.identificationDocument ?? null).toBeNull();
  });

  it("sends a voter's card to a person instead of asking a registry", () => {
    expect(kycVerificationRequestOf(record("installer", { ...INSTALLER, idType: "voters_card" }))).toEqual({
      review: { status: "manual_review", reason: "This ID type cannot be checked automatically." },
    });
  });

  it("knows when a verification was asked for details that have since changed", () => {
    const request = requestOf(record("installer", INSTALLER));
    expect(askedFor(request, verification(request))).toBe(true);
    expect(askedFor(requestOf(record("installer", { ...INSTALLER, idNumber: "B7654321" })), verification(request))).toBe(false);
  });

  it("asks again when the partner's checked contact name changed", () => {
    const asked = requestOf(record("partner", { ...PARTNER, ...CONTACT }));
    expect(askedFor(requestOf(record("partner", { ...PARTNER, ...CONTACT, contactFirstName: "Joan" })), verification(asked))).toBe(false);
    expect(askedFor(requestOf(record("partner", { ...PARTNER, ...CONTACT, companyPhone: "+2348011111111" })), verification(asked))).toBe(true);
  });

  it("names the check in a refusal but never quotes the registry", () => {
    const request = requestOf(record("partner", PARTNER));
    const verdict = kycVerdictOf(verification(request, { state: "failed" }), [
      result("cac_registration", "mismatch"),
      result("tax_identification", "match"),
    ]);

    expect(verdict).toEqual({
      status: "rejected",
      reason: "The CAC registration details do not match the registry.",
      checks: [
        { check: "cac_registration", label: "CAC registration", verdict: "mismatch" },
        { check: "tax_identification", label: "TIN", verdict: "match" },
      ],
    });
    expect(JSON.stringify(verdict)).not.toContain("Jane Roe");
  });

  it("sends an unanswered check to a person", () => {
    const request = requestOf(record("partner", PARTNER));
    expect(kycVerdictOf(verification(request, { state: "needs_review" }), [result("tax_identification", "unavailable")]))
      .toMatchObject({ status: "manual_review", reason: "The TIN could not be checked automatically." });
  });
});

describe("EngineKycVerifier", () => {
  it("starts a verification and answers verifying without waiting for a registry", async () => {
    const e = engine();
    const verdict = await new EngineKycVerifier(e.verifications, gate()).verify(record("installer", INSTALLER));

    expect(verdict).toEqual({ status: "verifying", reason: null });
    expect(e.started).toHaveLength(1);
    expect(e.kick).toHaveBeenCalledWith("verification-2");
  });

  it("accepts the submission without starting anything while the flag passes everyone unchecked", async () => {
    const e = engine();
    const verdict = await new EngineKycVerifier(e.verifications, gate("pass")).verify(record("installer", INSTALLER));

    expect(verdict).toEqual({ status: "verified", reason: null });
    expect(e.start).not.toHaveBeenCalled();
  });

  it("sends a voter's card to a person without starting a verification", async () => {
    const e = engine();
    const verdict = await new EngineKycVerifier(e.verifications, gate()).verify(
      record("installer", { ...INSTALLER, idType: "voters_card" }),
    );

    expect(verdict.status).toBe("manual_review");
    expect(e.start).not.toHaveBeenCalled();
  });

  it("stays verifying when the start fails, so the sweep can pick it up", async () => {
    const e = engine();
    e.start.mockRejectedValueOnce(new Error("database is away"));

    const verdict = await new EngineKycVerifier(e.verifications, gate()).verify(record("partner", PARTNER));

    expect(verdict).toEqual({ status: "verifying", reason: null });
  });
});

describe("DevicePartnerKycListener", () => {
  let stored: StoredKyc;
  let settled: Array<{ subject: string; verdict: KycVerdict }>;
  let saveInstaller: ReturnType<typeof vi.fn>;
  let registered: KycResultListener[];
  let e: ReturnType<typeof engine>;
  let afterRead: (() => void) | undefined;

  beforeEach(() => {
    settled = [];
    afterRead = undefined;
    registered = [];
    saveInstaller = vi.fn();
    e = engine();
  });

  function listener() {
    const repo = {
      kycIdNumberInUse: async () => false,
      enabled: true,
      kyc: async () => {
        const read = stored;
        afterRead?.();
        return read;
      },
      settleKyc: async (subject: string, _id: string, verdict: KycVerdict, _now: Date, readAt: Date) => {
        if (stored.status !== "verifying" || readAt.getTime() !== stored.updatedAt.getTime()) return false;
        settled.push({ subject, verdict });
        stored = { ...stored, status: verdict.status as StoredKyc["status"] };
        return true;
      },
    } as unknown as DevicePartnerRepository;
    const installers = {
      findById: async () => ({ id: "sub-1", state: "Lagos", city: "Ikeja", serviceAreas: [], capabilities: [] }),
      save: saveInstaller,
    } as unknown as InstallerRepository;
    const listeners = { register: (l: KycResultListener) => registered.push(l) } as unknown as KycResultListeners;
    return new DevicePartnerKycListener(repo, e.verifications, installers, listeners);
  }

  it("runs, passes or holds the queue by the kyc_device_partners flag", async () => {
    const l = listener();
    for (const [mode, kycSwitch] of [["checks", "run"], ["pass", "pass"], ["unavailable", "hold"]] as const) {
      Object.assign(l, { kycGate: gate(mode) });
      expect(await registered[0].switchFor?.(verification(requestOf(record("partner", PARTNER))))).toBe(kycSwitch);
    }
  });

  it("listens for both partners and installers", () => {
    listener();
    expect(registered.map((l) => l.subjectType)).toEqual(["partner", "installer"]);
  });

  it("verifies an installer that passed and applies their area and skills", async () => {
    stored = record("installer", { ...INSTALLER, state: "Lagos", capabilities: ["installation"] });
    await listener().onFinal("installer", verification(requestOf(stored)), [result("identity", "match")]);

    expect(settled).toEqual([{
      subject: "installer",
      verdict: { status: "verified", reason: null, checks: [{ check: "identity", label: "ID", verdict: "match" }] },
    }]);
    expect(saveInstaller).toHaveBeenCalledTimes(1);
  });

  it("rejects a partner whose CAC did not match", async () => {
    stored = record("partner", PARTNER);
    await listener().onFinal("partner", verification(requestOf(stored), { state: "failed" }), [result("cac_registration", "mismatch")]);

    expect(settled[0].verdict.status).toBe("rejected");
    expect(saveInstaller).not.toHaveBeenCalled();
  });

  it("leaves a record an admin already decided alone", async () => {
    stored = record("partner", PARTNER, { status: "verified" });
    await listener().onFinal("partner", verification(requestOf(stored), { state: "failed" }), []);

    expect(settled).toEqual([]);
  });

  it("asks again instead of applying an answer about details edited since", async () => {
    stored = record("installer", { ...INSTALLER, idNumber: "B7654321" });
    const old = verification(requestOf(record("installer", INSTALLER)));

    await listener().onFinal("installer", old, [result("identity", "match")]);

    expect(settled).toEqual([]);
    expect(e.started).toEqual([expect.objectContaining({ identificationNumber: "B7654321" })]);
    expect(e.kick).toHaveBeenCalledTimes(1);
  });

  it("finishes an installer's area and skills when a hand-back is retried after the verdict landed", async () => {
    stored = record("installer", { ...INSTALLER, state: "Lagos" });
    saveInstaller.mockRejectedValueOnce(new Error("database is away"));
    const l = listener();
    const done = verification(requestOf(stored));

    await expect(l.onFinal("installer", done, [])).rejects.toThrow();
    await l.onFinal("installer", done, []);

    expect(settled).toHaveLength(1);
    expect(saveInstaller).toHaveBeenCalledTimes(2);
  });

  it("reads again instead of verifying a number edited after the read", async () => {
    stored = record("installer", INSTALLER);
    const old = verification(requestOf(stored));
    // The edit lands between the listener's read and its write.
    afterRead = () => {
      stored = { ...stored, fields: { ...stored.fields, idNumber: "B7654321" }, updatedAt: new Date(NOW.getTime() + 1000) };
      afterRead = undefined;
    };

    await listener().onFinal("installer", old, [result("identity", "match")]);

    expect(settled).toEqual([]);
    expect(e.started).toEqual([expect.objectContaining({ identificationNumber: "B7654321" })]);
  });

  it("settles after an unrelated change once it has read the record again", async () => {
    stored = record("partner", PARTNER);
    const done = verification(requestOf(stored));
    afterRead = () => {
      stored = { ...stored, updatedAt: new Date(NOW.getTime() + 1000) };
      afterRead = undefined;
    };

    await listener().onFinal("partner", done, []);

    expect(settled).toHaveLength(1);
    expect(e.start).not.toHaveBeenCalled();
  });

  it("fails the hand-back when the record keeps changing, so the engine retries it later", async () => {
    stored = record("partner", PARTNER);
    const done = verification(requestOf(stored));
    afterRead = () => { stored = { ...stored, updatedAt: new Date(stored.updatedAt.getTime() + 1) }; };

    await expect(listener().onFinal("partner", done, [])).rejects.toThrow(/kept changing/);
    expect(settled).toEqual([]);
  });

  it("holds a registry approval for a person when a document could not be read", async () => {
    stored = record("partner", PARTNER, { checks: [{ check: "document:proof_of_address", label: "proof of business address", verdict: "unreadable" }] });
    await listener().onFinal("partner", verification(requestOf(stored)), [result("cac_registration", "match")]);

    expect(settled[0].verdict).toMatchObject({
      status: "manual_review",
      reason: "The proof of business address could not be read clearly, so an admin will check it.",
    });
    expect(settled[0].verdict.checks?.map((c) => c.check)).toEqual(["document:proof_of_address", "cac_registration"]);
  });

  it("reaches the same place when the same result is handed over twice", async () => {
    stored = record("partner", PARTNER);
    const done = verification(requestOf(stored));
    const l = listener();

    await l.onFinal("partner", done, []);
    await l.onFinal("partner", done, []);

    expect(settled).toHaveLength(1);
  });
});

describe("KycService submit", () => {
  const FULL_INSTALLER = {
    ...INSTALLER, email: "john@example.com", phoneNumber: "+2348000000000", state: "Lagos", city: "Ikeja",
    lga: "Ikeja", serviceAreas: ["Ikeja"], capabilities: ["installation"], workingDays: ["mon"], timeSlots: ["08:00-10:00"],
  };

  it("refuses an ID number another submitted installer already holds, whatever the name", async () => {
    const stored = record("installer", FULL_INSTALLER, { status: "in_progress", documents: { id_copy: DOC } });
    const saveKyc = vi.fn();
    const repo = {
      kyc: async () => stored,
      saveKyc,
      kycIdNumberInUse: async () => true,
    } as unknown as DevicePartnerRepository;
    const verify = vi.fn();

    await expect(new KycService(repo, {} as never, {} as never, { verify }, config()).submit("installer", "sub-1"))
      .rejects.toThrow("already used by another account");
    expect(verify).not.toHaveBeenCalled();
    expect(saveKyc).not.toHaveBeenCalled();
  });

  it("never undoes a verdict the listener wrote while submit was still running", async () => {
    let stored = record("installer", FULL_INSTALLER, { status: "in_progress", documents: { id_copy: DOC } });
    const saves: StoredKyc[] = [];
    const repo = {
      kycIdNumberInUse: async () => false,
      kyc: async () => stored,
      saveKyc: async (k: StoredKyc) => { saves.push(k); stored = k; },
    } as unknown as DevicePartnerRepository;
    // A verification so fast that the listener settles it before verify() returns.
    const verifier = {
      verify: async () => {
        stored = { ...stored, status: "verified" };
        return { status: "verifying" as const, reason: null };
      },
    };

    const answered = await new KycService(repo, {} as never, {} as never, verifier, config()).submit("installer", "sub-1");

    expect(answered.status).toBe("verifying");
    expect(saves).toHaveLength(1);
    expect(stored.status).toBe("verified");
  });

  it("never writes back a status read before the verdict landed when a submitted record is edited", async () => {
    let stored = record("installer", FULL_INSTALLER, { status: "verifying", documents: { id_copy: DOC } });
    const saveKyc = vi.fn();
    const repo = {
      kycIdNumberInUse: async () => false,
      // The verdict lands right after this read.
      kyc: async () => {
        const read = stored;
        stored = { ...stored, status: "verified" };
        return read;
      },
      saveKyc,
      saveKycFields: async (_s: string, _id: string, fields: Record<string, unknown>) => {
        stored = { ...stored, fields };
      },
    } as unknown as DevicePartnerRepository;
    const verifier = { verify: vi.fn() };

    await new KycService(repo, {} as never, {} as never, verifier, config()).saveFields("installer", "sub-1", { workingDays: ["tue"] });

    expect(stored.status).toBe("verified");
    expect(stored.fields.workingDays).toEqual(["tue"]);
    expect(saveKyc).not.toHaveBeenCalled();
    expect(verifier.verify).not.toHaveBeenCalled();
  });

  type DocumentCheckStub = { check: () => Promise<Array<{ check: string; label: string; verdict: string; details?: string[] }>> };

  function editable(
    status: StoredKyc["status"], fields: Record<string, unknown>, subject: StoredKyc["subjectType"] = "installer", documentChecks?: DocumentCheckStub,
  ) {
    const documents: StoredKyc["documents"] = subject === "partner"
      ? { certificate_of_incorporation: DOC, proof_of_address: DOC, contact_id: DOC }
      : { id_copy: DOC };
    const state = { stored: record(subject, fields, { status, documents }) };
    const repo = {
      kycIdNumberInUse: async () => false,
      kyc: async () => state.stored,
      saveKyc: async (k: StoredKyc) => { state.stored = k; },
      saveKycFields: async (_s: string, _id: string, f: Record<string, unknown>) => { state.stored = { ...state.stored, fields: f }; },
    } as unknown as DevicePartnerRepository;
    const verifier = { verify: vi.fn(async () => ({ status: "verifying" as const, reason: null })) };
    return { state, verifier, service: new KycService(repo, {} as never, {} as never, verifier, config(), undefined, documentChecks as never) };
  }

  it("checks again when a checked field is edited while a check is running", async () => {
    const { verifier, service } = editable("verifying", FULL_INSTALLER);

    await service.saveFields("installer", "sub-1", { idNumber: "B7654321" });

    expect(verifier.verify).toHaveBeenCalledWith(expect.objectContaining({
      status: "verifying", fields: expect.objectContaining({ idNumber: "B7654321" }),
    }));
  });

  const FULL_PARTNER = {
    ...PARTNER, ...CONTACT, companyEmail: "ops@arne.test", companyPhone: "+2348000000000", address: "1 Road", state: "Lagos", city: "Ikeja",
  };

  it("does not check again when only the partner's phone changed", async () => {
    const { state, verifier, service } = editable("verified", FULL_PARTNER, "partner");

    await service.saveFields("partner", "sub-1", { companyPhone: "+2348011111111" });

    expect(state.stored.fields.companyPhone).toBe("+2348011111111");
    expect(verifier.verify).not.toHaveBeenCalled();
  });

  it("checks again when the partner's contact name changed, and keeps the whole name in step", async () => {
    const { state, verifier, service } = editable("verified", FULL_PARTNER, "partner");

    await service.saveFields("partner", "sub-1", { contactFirstName: "Joan" });

    expect(state.stored.fields.contactName).toBe("Joan Ada Doe");
    expect(verifier.verify).toHaveBeenCalledTimes(1);
  });

  it("refuses to resubmit a verification that is already approved", async () => {
    const { verifier, service } = editable("verified", FULL_PARTNER, "partner");

    await expect(service.submit("partner", "sub-1")).rejects.toThrow(/already approved/);
    expect(verifier.verify).not.toHaveBeenCalled();
  });

  it("rejects on a document that reads differently, before asking any registry", async () => {
    const { state, verifier, service } = editable("in_progress", FULL_PARTNER, "partner", { check: async () => [
      { check: "document:certificate_of_incorporation", label: "certificate of incorporation", verdict: "mismatch", details: ["RC number"] },
    ] });

    await service.submit("partner", "sub-1");

    expect(verifier.verify).not.toHaveBeenCalled();
    expect(state.stored).toMatchObject({
      status: "rejected",
      decisionReason: "The certificate of incorporation does not match the RC number you entered.",
      decidedBy: { kind: "system" },
    });
  });

  it("keeps the document outcomes on the waiting record for the listener", async () => {
    const { state, service } = editable("in_progress", FULL_PARTNER, "partner", { check: async () => [
      { check: "document:proof_of_address", label: "proof of business address", verdict: "unreadable", details: ["address"] },
    ] });

    await service.submit("partner", "sub-1");

    expect(state.stored.status).toBe("verifying");
    expect(state.stored.checks).toEqual([{ check: "document:proof_of_address", label: "proof of business address", verdict: "unreadable" }]);
  });

  it("refuses a document upload once the KYC is verified", async () => {
    const { state, service } = editable("verified", FULL_INSTALLER);
    const before = state.stored.documents;

    await expect(service.uploadDocument("installer", "sub-1", "id_copy", undefined)).rejects.toThrow(/after verification/);
    expect(state.stored.documents).toBe(before);
  });

  it("clears the last verdict's reason while a resubmission is checked", async () => {
    let stored = record("installer", FULL_INSTALLER, {
      status: "rejected", decisionReason: "The ID details do not match the registry.", documents: { id_copy: DOC },
      checks: [{ check: "identity", label: "ID", verdict: "mismatch" }], decidedBy: { kind: "system" }, decidedAt: NOW,
    });
    const repo = {
      kycIdNumberInUse: async () => false,
      kyc: async () => stored,
      saveKyc: async (k: StoredKyc) => { stored = k; },
    } as unknown as DevicePartnerRepository;
    const verifier = { verify: async () => ({ status: "verifying" as const, reason: null }) };

    await new KycService(repo, {} as never, {} as never, verifier, config()).submit("installer", "sub-1");

    expect(stored).toMatchObject({ status: "verifying", decisionReason: null, checks: [], decidedBy: null, decidedAt: null });
  });
});

describe("DevicePartnerKycListener without a database", () => {
  it("has nothing to update without a database", async () => {
    const kyc = vi.fn();
    const repo = { enabled: false, kyc } as unknown as DevicePartnerRepository;
    const listeners = { register: vi.fn() } as unknown as KycResultListeners;
    const l = new DevicePartnerKycListener(repo, engine().verifications, {} as InstallerRepository, listeners);

    const request = requestOf(record("installer", INSTALLER));
    await l.onFinal("installer", verification(request), []);

    expect(kyc).not.toHaveBeenCalled();
  });
});

describe("DevicePartnerKycSweep", () => {
  let waiting: StoredKyc[];
  let e: ReturnType<typeof engine>;

  beforeEach(() => {
    waiting = [];
    e = engine();
  });

  function sweep(mode: "checks" | "pass" | "unavailable" = "checks") {
    const repo = { kycAwaitingVerification: async () => waiting } as unknown as DevicePartnerRepository;
    return new DevicePartnerKycSweep(config(), repo, e.verifications, gate(mode));
  }

  it("starts a record whose submit could not start one", async () => {
    waiting = [record("partner", PARTNER)];

    expect(await sweep().run(NOW)).toEqual({ started: 1 });
    expect(e.kick).toHaveBeenCalledTimes(1);
  });

  it("leaves a record with a running verification alone", async () => {
    waiting = [record("partner", PARTNER)];
    e.latestForSubject.mockResolvedValueOnce(verification(requestOf(waiting[0]), { state: "checking", finalStateSavedAt: null }));

    expect(await sweep().run(NOW)).toEqual({ started: 0 });
  });

  it("leaves a finished verification the engine has not handed over yet", async () => {
    waiting = [record("partner", PARTNER)];
    e.latestForSubject.mockResolvedValueOnce(verification(requestOf(waiting[0]), { deliveredAt: null }));

    expect(await sweep().run(NOW)).toEqual({ started: 0 });
  });

  it("starts a resubmission whose last verification was already handed over", async () => {
    waiting = [record("partner", PARTNER)];
    e.latestForSubject.mockResolvedValueOnce(verification(requestOf(waiting[0]), { deliveredAt: NOW }));

    expect(await sweep().run(NOW)).toEqual({ started: 1 });
  });

  it("keeps the batch going after one failed start", async () => {
    waiting = [record("partner", PARTNER), record("installer", INSTALLER, { subjectId: "sub-2" })];
    e.start.mockRejectedValueOnce(new Error("database is away"));

    expect(await sweep().run(NOW)).toEqual({ started: 1 });
  });

  it("leaves a record whose ID type no registry checks to a person", async () => {
    waiting = [record("installer", { ...INSTALLER, idType: "voters_card" })];

    expect(await sweep().run(NOW)).toEqual({ started: 0 });
    expect(e.start).not.toHaveBeenCalled();
  });

  it("does nothing while the checks are switched off and unavailable", async () => {
    waiting = [record("partner", PARTNER)];

    expect(await sweep("unavailable").run(NOW)).toEqual({ started: 0 });
    expect(e.start).not.toHaveBeenCalled();
  });

  it("still starts a stuck record while KYC passes everyone, for the engine to pass", async () => {
    waiting = [record("partner", PARTNER)];

    expect(await sweep("pass").run(NOW)).toEqual({ started: 1 });
    expect(e.kick).toHaveBeenCalledTimes(1);
  });
});
