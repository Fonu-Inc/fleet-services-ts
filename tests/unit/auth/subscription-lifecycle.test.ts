import { describe, expect, it } from "vitest";
import {
  autoRenewDue,
  expiryTiming,
  graceNoticeDay,
  priceAcceptDeadline,
  priceAcceptOverdue,
  priceChangeAction,
  reminderOffset,
  signerNameAccepted,
} from "@auth/onboarding/domain/subscription-lifecycle";

describe("renewal reminders", () => {
  it("lands on days 1, 3 and 7 of the last week: 7, 5 and 1 days left", () => {
    expect(reminderOffset("2026-12-31", "2026-12-24")).toBe(7);
    expect(reminderOffset("2026-12-31", "2026-12-26")).toBe(5);
    expect(reminderOffset("2026-12-31", "2026-12-30")).toBe(1);
  });

  it("catches up a missed day with the nearest bucket", () => {
    expect(reminderOffset("2026-12-31", "2026-12-25")).toBe(7);
    expect(reminderOffset("2026-12-31", "2026-12-28")).toBe(5);
  });

  it("sends nothing before the last week or on the end day", () => {
    expect(reminderOffset("2026-12-31", "2026-12-23")).toBeNull();
    expect(reminderOffset("2026-12-31", "2026-12-31")).toBeNull();
    expect(reminderOffset("2026-12-31", "2027-01-02")).toBeNull();
  });
});

describe("unpaid notices in grace", () => {
  it("go out on grace days 3 and 6 only", () => {
    const days = ["2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"]
      .map((today) => graceNoticeDay("2026-12-31", today));
    expect(days).toEqual([null, null, 3, null, null, 6, null, null]);
  });
});

describe("auto-renew and expiry grace", () => {
  it("auto-renews from the due date on", () => {
    expect(autoRenewDue("2026-12-31", "2026-12-30")).toBe(false);
    expect(autoRenewDue("2026-12-31", "2026-12-31")).toBe(true);
    expect(autoRenewDue("2026-12-31", "2027-01-03")).toBe(true);
  });

  it("gives seven days after the end before demotion", () => {
    expect(expiryTiming("2026-12-31", "2026-12-31").stage).toBe("current");
    expect(expiryTiming("2026-12-31", "2027-01-01")).toMatchObject({ stage: "in_grace", graceDaysLeft: 6, graceEndsOn: "2027-01-07" });
    expect(expiryTiming("2026-12-31", "2027-01-06")).toMatchObject({ stage: "in_grace", graceDaysLeft: 1 });
    expect(expiryTiming("2026-12-31", "2027-01-07")).toMatchObject({ stage: "in_grace", graceDaysLeft: 0 });
    expect(expiryTiming("2026-12-31", "2027-01-08").stage).toBe("past_grace");
  });
});

describe("price changes", () => {
  it("needs acceptance only for an increase over the agreed price", () => {
    expect(priceChangeAction(6_000, 7_000)).toBe("needs_acceptance");
    expect(priceChangeAction(6_000, 6_000)).toBe("apply");
    expect(priceChangeAction(6_000, 5_000)).toBe("apply");
  });

  it("gives seven days to accept and is overdue only after the deadline", () => {
    const deadline = priceAcceptDeadline("2026-12-11");
    expect(deadline).toBe("2026-12-18");
    expect(priceAcceptOverdue(deadline, "2026-12-18")).toBe(false);
    expect(priceAcceptOverdue(deadline, "2026-12-19")).toBe(true);
  });

  it("accepts the user's full name ignoring case and spacing", () => {
    expect(signerNameAccepted("  ada   LOVELACE ", "Ada Lovelace")).toBe(true);
    expect(signerNameAccepted("Grace Hopper", "Ada Lovelace")).toBe(false);
    expect(signerNameAccepted("A", null)).toBe(false);
    expect(signerNameAccepted("Ada Lovelace", null)).toBe(true);
    expect(signerNameAccepted(42, null)).toBe(false);
  });
});
