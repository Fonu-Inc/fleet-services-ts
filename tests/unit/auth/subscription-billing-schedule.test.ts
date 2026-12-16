import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { msUntilNextLagosMidnight } from "@auth/onboarding/domain/invoice-dates";
import { SubscriptionLifecycleService } from "../../../apps/auth/src/subscription-lifecycle.service";
import { SubscriptionNoticeService } from "../../../apps/auth/src/subscription-notice.service";
import { GetTenantStatusUseCase } from "../../../apps/auth/src/get-tenant-status.use-case";

const TENANT = "t1";
const invoice = { id: "inv1", number: "RNW-1", tenantId: TENANT, dueDate: "2026-12-31", totalKobo: 600_000, amountPaidKobo: 0, customerName: "Ada Haulage", lines: [] };

function lifecycle(overrides: { suspended?: boolean } = {}) {
  const notices = { sendScheduled: vi.fn(async (_input: { today: string; kind: string; daysLeft: number }) => "sent"), sendSuspended: vi.fn(async () => "sent") };
  let row: Record<string, unknown> | null = overrides.suspended ? { suspendedBy: "system" } : null;
  const suspensions = { findOne: vi.fn(async () => row) };
  const suspension = {
    suspend: vi.fn(async () => {
      row = { suspendedBy: "system", suspendedAt: new Date(), cascadeStatus: "complete" };
      return { status: "complete", counts: {} };
    }),
  };
  const mail = { reminder: vi.fn(async (_input: { offset: number; invoice?: { number: string } | null }) => "sent") };
  const invoices = { listOpenRenewals: vi.fn(async () => [invoice]), findById: vi.fn(async () => invoice) };
  const period = { tenantId: TENANT, applicationId: "a1", periodEnd: "2026-12-31", renewalInvoiceId: "inv1" };
  const periods = { currentPlanCodes: vi.fn(async () => new Map([[TENANT, "m2m_standard"]])), findActiveByTenant: vi.fn(async () => period) };
  const service = new SubscriptionLifecycleService(
    { autoRenew: vi.fn(async () => true) } as never,
    mail as never,
    invoices as never,
    {} as never,
    {} as never,
    {} as never,
    periods as never,
    { facts: vi.fn(async () => ({ terminated: false })) } as never,
    {} as never,
    notices as never,
    suspension as never,
    suspensions as never,
    {} as never,
    {} as never,
    { get: vi.fn(async () => ({ paused: false })) } as never,
    { autoSuspended: vi.fn(async () => undefined) } as never,
  );
  return { service, notices, suspension, mail, invoices };
}

describe("expiry grace", () => {
  it("sends unpaid notices on grace days 3 and 6 and suspends on day 8", async () => {
    const h = lifecycle();
    for (let day = 1; day <= 7; day += 1) await h.service.expiryGrace(`2027-01-0${day}`);

    expect(h.notices.sendScheduled.mock.calls.map(([input]) => [input.today, input.kind, input.daysLeft])).toEqual([
      ["2027-01-03", "grace_daily", 5],
      ["2027-01-06", "final", 2],
    ]);
    expect(h.suspension.suspend).not.toHaveBeenCalled();

    await h.service.expiryGrace("2027-01-08");
    expect(h.suspension.suspend).toHaveBeenCalledWith(TENANT, expect.objectContaining({ cause: "non_payment", unpaidSince: "2026-12-31", graceDays: 7 }));
    expect(h.notices.sendSuspended).toHaveBeenCalledTimes(1);
  });

  it("does not suspend twice", async () => {
    const h = lifecycle({ suspended: true });
    await h.service.expiryGrace("2027-01-09");
    expect(h.suspension.suspend).not.toHaveBeenCalled();
  });
});

describe("renewal reminders", () => {
  it("passes the renewal invoice only with the final reminder", async () => {
    const h = lifecycle();
    await h.service.reminders("2026-12-24");
    await h.service.reminders("2026-12-30");

    expect(h.mail.reminder.mock.calls.map(([input]) => [input.offset, input.invoice?.number ?? null])).toEqual([
      [7, null],
      [1, "RNW-1"],
    ]);
  });
});

describe("final reminder email", () => {
  function notice() {
    const service = new SubscriptionNoticeService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    const deliver = vi.spyOn(service as never, "deliver").mockResolvedValue("sent" as never);
    const pdf = vi.spyOn(service as never, "invoicePdf").mockResolvedValue([{ filename: "RNW-1.pdf" }] as never);
    return { service, deliver, pdf };
  }

  it("attaches the invoice PDF on the last reminder", async () => {
    const { service, deliver, pdf } = notice();
    await service.reminder({ tenantId: TENANT, periodEnd: "2026-12-31", offset: 1, daysLeft: 1, autoRenew: false, invoice: invoice as never });

    expect(pdf).toHaveBeenCalledWith(invoice, "2026-12-31");
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({
      subject: "Final reminder: your FleetPro subscription ends in 1 day",
      attachments: [{ filename: "RNW-1.pdf" }],
    }));
  });

  it("attaches nothing to earlier reminders", async () => {
    const { service, deliver, pdf } = notice();
    await service.reminder({ tenantId: TENANT, periodEnd: "2026-12-31", offset: 5, daysLeft: 5, autoRenew: true, invoice: invoice as never });

    expect(pdf).not.toHaveBeenCalled();
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ attachments: undefined }));
  });
});

describe("midnight run", () => {
  it("counts to the next 00:00 in Lagos", () => {
    expect(msUntilNextLagosMidnight(new Date("2027-01-07T22:59:00Z"))).toBe(60_000);
    expect(msUntilNextLagosMidnight(new Date("2027-01-07T23:00:00Z"))).toBe(24 * 60 * 60 * 1000);
  });
});

describe("tenant status", () => {
  function status(suspension: Record<string, unknown> | null, awaitingFirstPayment = false) {
    return new GetTenantStatusUseCase(
      { resolveAccessToken: () => ({ id: "u1", tenantId: TENANT }) } as never,
      { findById: async () => ({ id: "u1", accountStatus: "enabled" }) } as never,
      { findOne: async () => suspension } as never,
      { awaitingFirstPayment: async () => awaitingFirstPayment } as never,
    );
  }

  it("reports an unpaid tenant as paused and inactive while its users stay signed in", async () => {
    const since = new Date("2027-01-07T23:00:05Z");
    expect(await status({ cause: "non_payment", suspendedAt: since, unpaidSince: "2026-12-31" }).execute("token")).toEqual({
      tenantId: TENANT, active: false, paused: true, pausedSince: since.toISOString(), unpaidSince: "2026-12-31", awaitingFirstPayment: false,
    });
  });

  it("flags a never-paid admin-onboarded tenant without locking it out", async () => {
    expect(await status(null, true).execute("token")).toMatchObject({ active: true, paused: false, awaitingFirstPayment: true });
  });

  it("does not call a manual suspension paused", async () => {
    expect(await status({ cause: "manual", suspendedAt: new Date() }).execute("token")).toMatchObject({ active: true, paused: false });
    expect(await status(null).execute("token")).toMatchObject({ active: true, paused: false });
  });
});
