import { beforeEach, describe, expect, it, vi } from "vitest";
import { KycCircuitBreaker } from "@auth/kyc/application/circuit-breaker";
import { LivenessSessions } from "@auth/kyc/application/liveness-sessions";
import { KycProviderName } from "@auth/kyc/domain/provider";
import type { LivenessProvider, LivenessResult } from "@auth/kyc/domain/liveness";
import { InMemoryLivenessSessionRepository } from "@auth/kyc/infrastructure/persistence/in-memory-liveness-session.repository";
import { AdminDevicePartnersUseCases } from "@auth/device-partner/application/admin-device-partners.use-cases";
import { withDocumentChecks } from "@auth/device-partner/application/kyc-document-checks";
import { KycService } from "@auth/device-partner/application/kyc.service";
import type { KycSubject, StoredKyc } from "@auth/device-partner/domain/kyc";
import { OnboardingValidationError } from "@auth/onboarding/domain/onboarding-application.validation";
import { KycUnavailableError } from "../../../apps/auth/src/kyc-gate";

const NOW = new Date("2026-12-22T10:00:00Z");
const DOC = { key: "k", fileName: "id.jpg", mimeType: "image/jpeg", size: 10, uploadedAt: NOW.toISOString() };
const FIELDS: Record<KycSubject, Record<string, unknown>> = {
  partner: {
    companyName: "Arne Ltd", contactFirstName: "Jane", contactLastName: "Doe", companyEmail: "a@arne.ng", companyPhone: "+2348000000000",
    address: "1 Road", state: "Lagos", city: "Ikeja", cacNumber: "RC123456", contactIdType: "nin", contactIdNumber: "12345678901",
  },
  installer: {
    firstName: "John", lastName: "Doe", email: "j@x.ng", phoneNumber: "+2348000000000", state: "Lagos", city: "Ikeja", lga: "Ikeja",
    serviceAreas: ["Ikeja"], capabilities: ["installation"], workingDays: ["mon"], timeSlots: ["08:00-10:00"],
    idType: "nin", idNumber: "12345678901",
  },
};
const ID = { partner: ["contactIdType", "contactIdNumber"], installer: ["idType", "idNumber"] } as const;

function setup(subject: KycSubject, status: StoredKyc["status"] = "in_progress", providers = true) {
  const state = {
    mode: "checks" as "checks" | "pass",
    stored: {
      subjectType: subject, subjectId: "sub-1", status, fields: { ...FIELDS[subject] },
      documents: subject === "partner" ? { certificate_of_incorporation: DOC, proof_of_address: DOC, contact_id: DOC } : { id_copy: DOC },
      submittedAt: null, verifiedAt: null, decisionReason: null, checks: [], decidedBy: null, decidedAt: null, updatedAt: NOW,
    } as StoredKyc,
  };
  const repo = {
    kycIdNumberInUse: async () => false,
    kyc: async () => state.stored,
    saveKyc: async (k: StoredKyc) => { state.stored = k; },
    saveKycFields: async (_s: string, _i: string, fields: Record<string, unknown>) => { state.stored = { ...state.stored, fields }; },
  };
  const next: { result: LivenessResult | null } = { result: null };
  const provider = (name: KycProviderName): LivenessProvider => ({
    name, configured: true,
    openSession: vi.fn(async (reference: string, identity) => ({
      kind: "ok" as const,
      launch: {
        provider: KycProviderName.Dojah as const, appId: "a", publicKey: "p", widgetId: "w", referenceId: reference,
        idType: identity.identificationType, idNumber: identity.identificationNumber,
      },
    })),
    fetchResult: async () => null,
    parseWebhook: () => (next.result ? { kind: "result", result: next.result } : { kind: "invalid" }),
  });
  const rows = new InMemoryLivenessSessionRepository();
  const lead = provider(KycProviderName.Dojah);
  const sessions = new LivenessSessions(providers ? [lead] : [], rows, new KycCircuitBreaker());
  const verify = vi.fn(async () => ({ status: "verifying" as const, reason: null }));
  const service = new KycService(
    repo as never, {} as never, {} as never, { verify }, {} as never, { mode: async () => state.mode } as never, undefined, sessions,
  );
  const report = async (reference: string, status: "passed" | "failed", reason: string | null = null, extra: Partial<LivenessResult> = {}) => {
    next.result = { reference, status, livenessScore: 97, matchScore: status === "passed" ? 92 : 30, reason, face: status === "passed" ? "matched" : "not_matched",
      checkedId: { type: "nin", number: "12345678901" }, ...extra };
    return sessions.receiveWebhook(KycProviderName.Dojah, Buffer.from("{}"), {});
  };
  const start = async () => ((await service.openLiveness(subject, "sub-1")).launch as { referenceId: string }).referenceId;
  return { state, service, sessions, rows, lead, verify, report, start };
}

const refusedOn = (field: string) => (error: unknown) => error instanceof OnboardingValidationError && error.field === field;

describe.each(["partner", "installer"] as const)("%s liveness", (subject) => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => { t = setup(subject); });

  it("asks for the ID type and number first", async () => {
    for (const field of ID[subject]) {
      const missing = setup(subject);
      delete missing.state.stored.fields[field];
      await expect(missing.service.openLiveness(subject, "sub-1")).rejects.toSatisfy(refusedOn(field));
    }
  });

  it("hands the widget the ID on the KYC", async () => {
    const opened = await t.service.openLiveness(subject, "sub-1");
    expect(opened).toMatchObject({ status: "pending", provider: "dojah", launch: { idType: "nin", idNumber: "12345678901" } });
  });

  it("refuses submit until a provider result passed, never on a started check", async () => {
    await expect(t.service.submit(subject, "sub-1")).rejects.toSatisfy(refusedOn("liveness"));
    const reference = await t.start();
    await expect(t.service.submit(subject, "sub-1")).rejects.toSatisfy(refusedOn("liveness"));
    expect(t.verify).not.toHaveBeenCalled();

    await t.report(reference, "passed");
    expect((await t.service.submit(subject, "sub-1")).status).toBe("verifying");
  });

  it("shows a failure with its reason and lets the check be taken again", async () => {
    await t.report(await t.start(), "failed", "Face does not match");
    await expect(t.service.submit(subject, "sub-1")).rejects.toSatisfy(refusedOn("liveness"));
    expect((await t.service.adminView(t.state.stored)).liveness).toMatchObject({
      status: "failed", provider: "dojah", matchScore: 30, reason: "Face does not match",
    });
    await t.report(await t.start(), "passed");
    expect((await t.service.livenessStatus(subject, "sub-1")).status).toBe("passed");
  });

  it("drops a pass, and a check still open, when the ID number changes", async () => {
    await t.report(await t.start(), "passed");
    await t.service.saveFields(subject, "sub-1", { [ID[subject][1]]: "99999999999" });
    await expect(t.service.submit(subject, "sub-1")).rejects.toSatisfy(refusedOn("liveness"));

    const open = await t.start();
    await t.service.saveFields(subject, "sub-1", { [ID[subject][1]]: "88888888888" });
    await t.report(open, "passed");
    expect((await t.service.livenessStatus(subject, "sub-1")).status).toBe("abandoned");
  });

  it("keeps the pass when another detail or the same ID is saved", async () => {
    await t.report(await t.start(), "passed");
    await t.service.saveFields(subject, "sub-1", { [ID[subject][1]]: "12345678901", state: "Lagos" });
    expect((await t.service.livenessStatus(subject, "sub-1")).status).toBe("passed");
  });

  it.each(["verified", "verifying", "manual_review"] as const)("sends a %s KYC back to a draft when its ID changes", async (status) => {
    const submitted = setup(subject, status);
    const saved = await submitted.service.saveFields(subject, "sub-1", { [ID[subject][1]]: "99999999999" });
    expect(saved).toMatchObject({ status: "in_progress", submittedAt: null, verifiedAt: null });
    expect(submitted.verify).not.toHaveBeenCalled();
  });

  it("passes unchecked while KYC is switched off", async () => {
    t.state.mode = "pass";
    expect(await t.service.openLiveness(subject, "sub-1")).toMatchObject({ status: "passed", provider: null, launch: null });
    const untouched = setup(subject);
    untouched.state.mode = "pass";
    await untouched.service.submit(subject, "sub-1");
    expect(untouched.verify).toHaveBeenCalled();
  });

  it("needs the check once KYC is back on after passing unchecked", async () => {
    t.state.mode = "pass";
    await t.service.openLiveness(subject, "sub-1");
    t.state.mode = "checks";
    await expect(t.service.submit(subject, "sub-1")).rejects.toSatisfy(refusedOn("liveness"));
    expect(await t.start()).toMatch(/^fpl_/);
  });

  it("lets an unconfirmed check be submitted, but never verified without an admin", async () => {
    await t.report(await t.start(), "passed", null, { face: "unknown", matchScore: null });
    expect(await t.service.openLiveness(subject, "sub-1")).toMatchObject({ status: "review", launch: null });

    const submitted = await t.service.submit(subject, "sub-1");
    // What the listener does when every registry check passes.
    expect(withDocumentChecks({ status: "verified", reason: null }, submitted.checks)).toMatchObject({
      status: "manual_review", reason: "The liveness check could not be confirmed automatically, so an admin will check it.",
    });
    expect(withDocumentChecks({ status: "rejected", reason: "ID not found" }, submitted.checks).status).toBe("rejected");

    // And when the verifier answers at once.
    t.verify.mockResolvedValueOnce({ status: "verified", reason: null } as never);
    expect((await t.service.submit(subject, "sub-1")).status).toBe("manual_review");
    expect((await t.service.decide(subject, "sub-1", true, null, { kind: "admin", id: "a", email: "a@x.ng" })).status).toBe("verified");
  });

  it("does not hold a confirmed check for an admin", async () => {
    await t.report(await t.start(), "passed");
    t.verify.mockResolvedValueOnce({ status: "verified", reason: null } as never);
    expect((await t.service.submit(subject, "sub-1")).status).toBe("verified");
  });

  it("sends an ID the provider did not check to review, and drops that when the ID changes", async () => {
    t.state.stored.fields[ID[subject][0]] = "drivers_licence";
    await t.report(await t.start(), "passed");
    expect((await t.service.livenessStatus(subject, "sub-1")).status).toBe("review");
    await t.service.saveFields(subject, "sub-1", { [ID[subject][1]]: "ABC123456789" });
    await expect(t.service.submit(subject, "sub-1")).rejects.toSatisfy(refusedOn("liveness"));
  });

  it("lets an unconfirmed check be taken again once an admin rejected the KYC", async () => {
    await t.report(await t.start(), "passed", null, { face: "unknown" });
    t.state.stored = { ...t.state.stored, status: "rejected" };
    await t.report(await t.start(), "passed");
    expect((await t.service.livenessStatus(subject, "sub-1")).status).toBe("passed");
  });

  it("fails a pass taken with somebody else's NIN, and never repeats the number", async () => {
    await t.report(await t.start(), "passed", null, { checkedId: { type: "nin", number: "99999999999" } });
    const status = await t.service.livenessStatus(subject, "sub-1");
    expect(status).toMatchObject({ status: "failed", reason: expect.stringContaining("different ID") });
    expect(JSON.stringify(status)).not.toContain("99999999999");
    await t.report(await t.start(), "passed");
    expect((await t.service.livenessStatus(subject, "sub-1")).status).toBe("passed");
  });

  it("drops a session whose ID was changed while the provider was opening it", async () => {
    const open = t.lead.openSession.bind(t.lead);
    t.lead.openSession = async (reference, identity) => {
      await t.service.saveFields(subject, "sub-1", { [ID[subject][1]]: "88888888888" });
      return open(reference, identity);
    };
    await expect(t.service.openLiveness(subject, "sub-1")).rejects.toSatisfy(refusedOn("liveness"));
    expect((await t.rows.listForSubject({ type: subject, id: "sub-1" })).map((s) => s.status)).toEqual(["abandoned"]);
  });

  it("never lets a result read before an ID change bring the pass back", async () => {
    const reference = await t.start();
    const stale = await t.rows.findByReference(reference);
    await t.service.saveFields(subject, "sub-1", { [ID[subject][1]]: "88888888888" });
    vi.spyOn(t.rows, "findByReference").mockResolvedValueOnce(stale);
    await t.report(reference, "passed");
    expect((await t.service.livenessStatus(subject, "sub-1")).status).toBe("abandoned");
  });

  it("answers unavailable without a provider, and refuses an approved KYC", async () => {
    await expect(setup(subject, "in_progress", false).service.openLiveness(subject, "sub-1")).rejects.toBeInstanceOf(KycUnavailableError);
    await expect(setup(subject, "verified").service.openLiveness(subject, "sub-1")).rejects.toSatisfy(refusedOn("kyc"));
  });
});

it("keeps a partner's and an installer's checks apart when they share an id", async () => {
  const t = setup("partner");
  await t.report(await t.start(), "passed");
  expect((await t.service.livenessStatus("installer", "sub-1")).status).toBe("none");
});

it("shows a draft held back by liveness on the admin review as failed, with the reason and scores", async () => {
  const t = setup("installer");
  await t.report(await t.start(), "failed", "Face does not match");
  const row = { name: "John Doe", email: null, phone: null, partner: null };
  const submitted = { ...t.state.stored, subjectId: "sub-2", status: "manual_review" as const, submittedAt: NOW };
  const uc = new AdminDevicePartnersUseCases(...(Array(16).fill(null) as ConstructorParameters<typeof AdminDevicePartnersUseCases>));
  Object.assign(uc, {
    kyc: t.service,
    repo: {
      kycSubmissions: async () => ({
        summary: {}, total: 2,
        items: [
          { ...row, kyc: t.state.stored, livenessFailure: { reason: "Face does not match", at: NOW } },
          { ...row, kyc: submitted, livenessFailure: null },
        ],
      }),
    },
  });
  vi.spyOn(uc as never, "staff").mockResolvedValue({ id: "a1" } as never);

  const { items } = await uc.kycSubmissions("token", { subjectType: "installer" });

  expect(items[0]).toMatchObject({
    status: "rejected", failed: true, submittedAt: NOW.toISOString(), decidedBy: { kind: "system" },
    decisionReason: "Liveness: Face does not match", liveness: { status: "failed", provider: "dojah", livenessScore: 97, matchScore: 30 },
  });
  expect(items[1]).toMatchObject({ status: "manual_review", failed: false, liveness: { status: "none" } });
});
