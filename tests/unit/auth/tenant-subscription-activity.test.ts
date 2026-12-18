import "reflect-metadata";
import { describe, expect, it } from "vitest";
import {
  GetTenantSubscriptionActivityUseCase,
  InvalidActivityWindowError,
} from "@auth/onboarding/application/use-cases/billing/tenant-subscription-activity.use-case";

const from = new Date("2026-12-14T23:00:00Z");
const to = new Date("2026-12-21T22:59:59Z");

function period(overrides: Record<string, unknown>) {
  return {
    id: "p", tenantId: "t1", applicationId: "a1", planCode: "basic", deviceCount: 1,
    periodStart: "2026-01-01", periodEnd: "2027-01-01", status: "active", renewalInvoiceId: null,
    origin: "purchase", paidAt: null, createdAt: new Date("2026-01-01T10:00:00Z"), updatedAt: new Date("2026-01-01T10:00:00Z"),
    ...overrides,
  };
}

function useCase(opts: { periods?: unknown[]; facts?: unknown[]; paid?: unknown[]; suspension?: unknown } = {}) {
  return new GetTenantSubscriptionActivityUseCase(
    { listByTenant: async () => opts.periods ?? [] } as never,
    { listFactsForTenant: async () => opts.facts ?? [] } as never,
    { listPaidForTenant: async () => opts.paid ?? [] } as never,
    { findOne: async () => opts.suspension ?? null } as never,
  );
}

describe("tenant subscription activity", () => {
  it("reports no changes when nothing happened in the window", async () => {
    const { data } = await useCase({ periods: [period({})] }).execute("t1", from, to);
    expect(data).toMatchObject({ planChanges: 0, renewals: 0, invoicesIssued: 0, paymentsReceived: 0, suspended: false, events: [] });
  });

  it("counts plan changes, renewals, invoices, payments and suspension inside the window only", async () => {
    const inside = new Date("2026-12-16T09:00:00Z");
    const { data } = await useCase({
      periods: [
        period({ id: "p3", planCode: "pro", origin: "renewal", createdAt: new Date("2026-12-18T09:00:00Z") }),
        period({ id: "p2", origin: "renewal", status: "renewed", createdAt: inside }),
        period({ id: "p1", status: "ended", periodEnd: "2026-12-15", updatedAt: inside }),
      ],
      facts: [
        { id: "i1", number: "RNW-1", createdAt: inside, totalKobo: 500_000 },
        { id: "i0", number: "INV-0", createdAt: new Date("2026-11-01T00:00:00Z"), totalKobo: 100 },
      ],
      paid: [
        { id: "pay1", reference: "ref1", paidAt: inside, amountKobo: 500_000 },
        { id: "pay0", reference: "ref0", paidAt: new Date("2026-12-22T00:00:00Z"), amountKobo: 100 },
      ],
      suspension: { suspendedAt: new Date("2026-12-20T00:00:00Z") },
    }).execute("t1", from, to);

    expect(data).toMatchObject({
      planChanges: 1, renewals: 1, licencesEnded: 1, invoicesIssued: 1, paymentsReceived: 1, paidNgn: 5000, suspended: true,
    });
    expect(data.events.map((entry) => entry.kind)).toEqual([
      "licence_ended", "renewed", "invoice_issued", "payment_received", "plan_changed", "suspended",
    ]);
    expect(data.events.find((entry) => entry.kind === "plan_changed")).toMatchObject({ planCode: "pro", previousPlanCode: "basic" });
  });

  it("reports the first purchase as a plan start", async () => {
    const { data } = await useCase({ periods: [period({ createdAt: new Date("2026-12-15T12:00:00Z") })] }).execute("t1", from, to);
    expect(data.events).toEqual([expect.objectContaining({ kind: "plan_started", planCode: "basic" })]);
    expect(data.planChanges).toBe(1);
  });

  it("rejects a reversed or oversized window", async () => {
    await expect(useCase().execute("t1", to, from)).rejects.toBeInstanceOf(InvalidActivityWindowError);
    await expect(useCase().execute("t1", new Date("2024-01-01T00:00:00Z"), to)).rejects.toBeInstanceOf(InvalidActivityWindowError);
  });
});
