import { describe, expect, it } from "vitest";
import { removalDateFor, unpaidStep } from "@auth/onboarding/infrastructure/sweeps/unpaid-onboarding-sweep.service";

const day = 24 * 60 * 60 * 1000;
const opened = new Date("2026-12-01T09:00:00Z");
const at = (days: number) => new Date(opened.getTime() + days * day);

describe("Unpaid onboarding timing", () => {
  it("waits until day 5 to remind", () => {
    expect(unpaidStep(opened, null, at(4.9))).toBeNull();
    expect(unpaidStep(opened, null, at(5))).toBe("remind");
  });

  it("removes on day 7 only after the reminder went out", () => {
    expect(unpaidStep(opened, at(5), at(6.9))).toBeNull();
    expect(unpaidStep(opened, at(5), at(7))).toBe("remove");
  });

  it("still gives two days' notice when the reminder went out late", () => {
    expect(unpaidStep(opened, at(9), at(10))).toBeNull();
    expect(unpaidStep(opened, at(9), at(11))).toBe("remove");
    expect(removalDateFor(opened, at(9))).toEqual(at(11));
    expect(removalDateFor(opened, at(5))).toEqual(at(7));
  });
});
