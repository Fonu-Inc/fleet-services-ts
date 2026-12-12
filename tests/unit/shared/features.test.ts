import { describe, expect, it } from "vitest";
import { FEATURE_CATALOG, evaluateFeatures, permissionsSwitchedOff, rolloutBucket, type FeatureFlagState } from "@shared/access";

const allOn = (): FeatureFlagState[] =>
  FEATURE_CATALOG.map((f) => ({ featureKey: f.key, parentKeys: f.parents, planCodes: null, isEnabled: true, rolloutPercentage: 100 }));

const set = (flags: FeatureFlagState[], key: string, change: Partial<FeatureFlagState>) =>
  flags.map((f) => (f.featureKey === key ? { ...f, ...change } : f));

const oo = { tenantId: "t-1", organizationType: "owner_operator", planCode: "starter" };
const ent = { tenantId: "t-2", organizationType: "enterprise", planCode: "pro" };

describe("evaluateFeatures", () => {
  it("gives each account type only the features under its root", () => {
    const ooFeatures = evaluateFeatures(allOn(), oo);
    expect(ooFeatures.has("owner_operator")).toBe(true);
    expect(ooFeatures.has("vehicles")).toBe(true);
    expect(ooFeatures.has("driver_insights")).toBe(true);
    expect(ooFeatures.has("dispatch_jobs")).toBe(false);
    expect(ooFeatures.has("enterprise")).toBe(false);
    expect(evaluateFeatures(allOn(), ent).has("dispatch_jobs")).toBe(true);
  });

  it("turns off every child when the root is off", () => {
    const features = evaluateFeatures(set(allOn(), "enterprise", { isEnabled: false }), ent);
    expect(features.size).toBe(0);
    expect(evaluateFeatures(set(allOn(), "enterprise", { isEnabled: false }), oo).has("vehicles")).toBe(true);
  });

  it("turns off a grandchild when its parent is off", () => {
    const flags = set(allOn(), "dispatch_jobs", { isEnabled: false });
    expect(evaluateFeatures(flags, ent).has("enable_ai_route_optimization")).toBe(false);
  });

  it("limits a flag to its plans", () => {
    const flags = set(allOn(), "reports", { planCodes: ["pro"] });
    expect(evaluateFeatures(flags, ent).has("reports")).toBe(true);
    expect(evaluateFeatures(flags, oo).has("reports")).toBe(false);
  });

  it("rolls out by a stable bucket", () => {
    const flags = set(allOn(), "reports", { rolloutPercentage: 0 });
    expect(evaluateFeatures(flags, ent).has("reports")).toBe(false);
    expect(rolloutBucket("reports", "t-2")).toBe(rolloutBucket("reports", "t-2"));
    expect(rolloutBucket("reports", "t-2")).toBeGreaterThanOrEqual(0);
    expect(rolloutBucket("reports", "t-2")).toBeLessThan(100);
  });

  it("has no account type for an unknown organisation", () => {
    expect(evaluateFeatures(allOn(), { tenantId: "t-3", organizationType: null, planCode: null }).size).toBe(0);
  });
});

describe("permissionsSwitchedOff", () => {
  it("removes a switched-off feature's permissions only for the types it sits under", () => {
    const flags = set(allOn(), "fuel", { isEnabled: false });
    expect(permissionsSwitchedOff(flags, evaluateFeatures(flags, ent), "enterprise").has("tenant.fuel.read")).toBe(true);
    expect(permissionsSwitchedOff(allOn(), evaluateFeatures(allOn(), oo), "owner_operator").has("tenant.fuel.read")).toBe(false);
  });

  it("keeps geofences readable but not changeable while geofencing is off", () => {
    const flags = set(allOn(), "geofences", { isEnabled: false });
    const off = permissionsSwitchedOff(flags, evaluateFeatures(flags, ent), "enterprise");
    expect(off.has("tenant.geofences.read")).toBe(false);
    expect(off.has("tenant.geofences.manage")).toBe(true);
  });

  it("removes nothing when every flag is on", () => {
    expect(permissionsSwitchedOff(allOn(), evaluateFeatures(allOn(), ent), "enterprise").size).toBe(0);
  });
});
