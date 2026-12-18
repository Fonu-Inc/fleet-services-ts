import { beforeEach, describe, expect, it } from "vitest";
import {
  corneringFromEvent,
  harshForces,
  harshTypesFromAlarm,
  inWindow,
  normaliseRuleInput,
  ViolationRuleInputError,
  windowDate,
} from "../../../apps/fleet/src/violations.domain";
import { InMemoryViolationsRepository } from "../../../apps/fleet/src/violations.repository";
import { ViolationsService } from "../../../apps/fleet/src/violations.service";

// 23 November 2026 is a Monday; Lagos is UTC+1.
const lagos = (iso: string) => new Date(`${iso}+01:00`);

describe("Violation rule input", () => {
  it("needs a scope that matches the page the rule sits on", () => {
    expect(() => normaliseRuleInput({ entity: "drivers", name: "Speed", type: "overspeeding", trigger: { speedKph: 100 }, scope: "all_vehicles", severity: "high" }))
      .toThrow(ViolationRuleInputError);
  });

  it("needs a speed for an overspeeding rule and ids for a selected scope", () => {
    expect(() => normaliseRuleInput({ entity: "vehicles", name: "Speed", type: "overspeeding", scope: "all_vehicles", severity: "high" })).toThrow(ViolationRuleInputError);
    expect(() => normaliseRuleInput({ entity: "vehicles", name: "Speed", type: "overspeeding", trigger: { speedKph: 100 }, scope: "selected_vehicles", severity: "high" }))
      .toThrow(ViolationRuleInputError);
  });

  it("keeps only the trigger fields for the rule's type", () => {
    const rule = normaliseRuleInput({ entity: "drivers", name: "Night", type: "restricted_hours", trigger: { restrictedStart: "23:00", restrictedEnd: "05:00", speedKph: 9 }, scope: "all_drivers", severity: "medium" });
    expect(rule.trigger).toEqual({ restrictedStart: "23:00", restrictedEnd: "05:00", restrictedDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] });
  });
});

describe("Time windows (Lagos)", () => {
  it("runs an overnight window past midnight into the next day", () => {
    expect(inWindow(lagos("2026-11-23T23:30:00"), "23:00", "05:00", ["Mon"])).toBe(true);
    expect(inWindow(lagos("2026-11-24T02:00:00"), "23:00", "05:00", ["Mon"])).toBe(true);
    expect(inWindow(lagos("2026-11-24T06:00:00"), "23:00", "05:00", ["Mon"])).toBe(false);
    expect(inWindow(lagos("2026-11-24T23:30:00"), "23:00", "05:00", ["Mon"])).toBe(false);
  });

  it("dates an overnight window by the evening it opened", () => {
    expect(windowDate(lagos("2026-11-23T23:30:00"), "23:00", "05:00")).toBe("2026-11-23");
    expect(windowDate(lagos("2026-11-24T02:00:00"), "23:00", "05:00")).toBe("2026-11-23");
    expect(windowDate(lagos("2026-11-24T02:00:00"), "01:00", "05:00")).toBe("2026-11-24");
  });
});

describe("Measured g-force", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 10, 23, 10, 0, s));
  it("reads braking, acceleration and cornering from two close fixes", () => {
    expect(harshForces({ speedKph: 60, heading: 0, at: at(0) }, { speedKph: 40, heading: 0, at: at(1) }).harsh_braking).toBeCloseTo(0.566, 2);
    expect(harshForces({ speedKph: 20, heading: 0, at: at(0) }, { speedKph: 35, heading: 0, at: at(1) }).harsh_acceleration).toBeCloseTo(0.425, 2);
    expect(harshForces({ speedKph: 36, heading: 350, at: at(0) }, { speedKph: 36, heading: 20, at: at(1) }).harsh_cornering).toBeCloseTo(0.534, 2);
  });
  it("reads nothing from fixes too far apart or out of order", () => {
    expect(harshForces({ speedKph: 80, heading: 0, at: at(0) }, { speedKph: 0, heading: 0, at: at(30) })).toEqual({});
    expect(harshForces({ speedKph: 80, heading: 0, at: at(5) }, { speedKph: 0, heading: 0, at: at(0) })).toEqual({});
  });
});

describe("Device alarms", () => {
  it("maps harsh-driving alarms and ignores the rest", () => {
    expect(harshTypesFromAlarm("hardBraking,sos")).toEqual(["harsh_braking"]);
    expect(harshTypesFromAlarm("hardCornering")).toEqual(["harsh_cornering"]);
    expect(harshTypesFromAlarm("powerCut")).toEqual([]);
    expect(harshTypesFromAlarm(undefined)).toEqual([]);
  });
});

describe("Violation engine", () => {
  let repo: InMemoryViolationsRepository;
  let service: ViolationsService;
  let published: unknown[];
  let behaviour: unknown[];

  beforeEach(() => {
    repo = new InMemoryViolationsRepository();
    published = [];
    behaviour = [];
    const vehicles = { findById: async (id: string) => ({ id, assignedDriverId: id === "v1" ? "d1" : null, ownerOperatorId: id === "v2" ? "op-1" : null }) } as never;
    const behavior = { recordEvent: async (_t: string, e: unknown) => (behaviour.push(e), { id: `e${behaviour.length}`, occurredAt: new Date().toISOString() }) } as never;
    const bus = { publish: async (_s: string, e: unknown) => void published.push(e) } as never;
    service = new ViolationsService(repo, vehicles, behavior, bus);
  });

  const fix = (iso: string, speedKph: number | null, alarm?: string) =>
    service.onFix({ tenantId: "t1", vehicleId: "v1", speedKph, latitude: 6.5, longitude: 3.4, at: lagos(iso), alarm });

  it("raises one overspeeding violation per unbroken run past the minimum duration", async () => {
    await service.createRule("t1", { entity: "vehicles", name: "Speed", type: "overspeeding", trigger: { speedKph: 100, minDurationSeconds: 30 }, scope: "all_vehicles", severity: "high" });

    await fix("2026-11-23T10:00:00", 120);
    expect(repo.violations).toHaveLength(0);
    await fix("2026-11-23T10:00:40", 125);
    await fix("2026-11-23T10:00:50", 130);
    expect(repo.violations).toHaveLength(1);
    expect(repo.violations[0]).toMatchObject({ vehicleId: "v1", driverId: "d1", recordedValue: "125 km/h", threshold: "100 km/h" });

    await fix("2026-11-23T10:01:00", 80);
    await fix("2026-11-23T10:05:00", 120);
    await fix("2026-11-23T10:05:31", 120);
    expect(repo.violations).toHaveLength(2);
    expect(published).toHaveLength(2);
  });

  it("notifies the first speeding run of a trip and only counts the rest", async () => {
    const claims: string[] = [];
    const gate = { claim: async (_t: string, _v: string, alertId: string) => (claims.push(alertId), { first: claims.length === 1, occurrences: claims.length }) };
    const bus = { publish: async (_s: string, e: unknown) => void published.push(e) } as never;
    const behavior = { recordEvent: async () => ({ id: "e", occurredAt: new Date().toISOString() }) } as never;
    service = new ViolationsService(repo, { findById: async (id: string) => ({ id }) } as never, behavior, bus, undefined, undefined, gate);
    await service.createRule("t1", { entity: "vehicles", name: "Speed", type: "overspeeding", trigger: { speedKph: 100 }, scope: "all_vehicles", severity: "high" });

    for (const [at, speed] of [["10:00:00", 120], ["10:01:00", 80], ["10:02:00", 120], ["10:03:00", 80], ["10:04:00", 120]] as const) {
      await fix(`2026-11-23T${at}`, speed);
    }

    expect(repo.violations).toHaveLength(3);
    expect(claims).toHaveLength(3);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ id: claims[0] });
  });

  it("raises restricted-hours driving once per vehicle per day, and not while parked", async () => {
    await service.createRule("t1", { entity: "drivers", name: "Night", type: "restricted_hours", trigger: { restrictedStart: "22:00", restrictedEnd: "05:00" }, scope: "all_drivers", severity: "medium", notify: false });

    await fix("2026-11-23T21:00:00", 40);
    await fix("2026-11-23T22:30:00", 0);
    expect(repo.violations).toHaveLength(0);
    await fix("2026-11-23T22:31:00", 40);
    await fix("2026-11-23T22:45:00", 50);
    expect(repo.violations).toHaveLength(1);
    expect(published).toHaveLength(0);
  });

  it("turns a tracker's harsh-braking alarm into a behaviour event and a violation", async () => {
    await service.createRule("t1", { entity: "drivers", name: "Braking", type: "harsh_braking", scope: "all_drivers", severity: "critical" });

    await fix("2026-11-23T10:00:00", 60, "hardBraking");

    expect(behaviour).toMatchObject([{ driverId: "d1", vehicleId: "v1", type: "harsh_braking" }]);
    expect(repo.violations).toMatchObject([{ type: "harsh_braking", driverId: "d1", severity: "critical", recordedValue: "Reported by device" }]);
  });

  it("feeds the driver score from device alarms and speeding even without rules", async () => {
    await fix("2026-11-23T10:00:00", 60, "hardBraking,overspeed");
    expect(behaviour).toMatchObject([{ type: "overspeeding" }, { type: "harsh_braking" }]);
    expect(repo.violations).toHaveLength(0);

    behaviour.length = 0;
    await service.createRule("t1", { entity: "vehicles", name: "Speed", type: "overspeeding", trigger: { speedKph: 100, minDurationSeconds: 0 }, scope: "all_vehicles", severity: "high" });
    await fix("2026-11-23T11:00:00", 120);
    await fix("2026-11-23T11:00:10", 125);
    expect(behaviour).toMatchObject([{ driverId: "d1", type: "overspeeding" }]);
  });

  it("credits an owner operator's own vehicle with no driver to the owner, keeping the violation driverless", async () => {
    await service.createRule("t1", { entity: "vehicles", name: "Braking", type: "harsh_braking", scope: "all_vehicles", severity: "high" });

    await service.onFix({ tenantId: "t1", vehicleId: "v2", speedKph: 60, latitude: 6.5, longitude: 3.4, at: lagos("2026-11-23T10:00:00"), alarm: "hardBraking,overspeed" });

    expect(behaviour).toMatchObject([{ driverId: "op-1", vehicleId: "v2", type: "overspeeding" }, { driverId: "op-1", vehicleId: "v2", type: "harsh_braking" }]);
    expect(repo.violations).toMatchObject([{ type: "harsh_braking", vehicleId: "v2", driverId: null }]);
  });

  it("records behaviour events for a vehicle with no driver and no owner", async () => {
    await service.onFix({ tenantId: "t1", vehicleId: "v3", speedKph: 60, latitude: 6.5, longitude: 3.4, at: lagos("2026-11-23T10:00:00"), alarm: "hardBraking,overspeed" });

    expect(behaviour).toMatchObject([{ driverId: null, vehicleId: "v3", type: "overspeeding" }, { driverId: null, vehicleId: "v3", type: "harsh_braking" }]);
  });

  it("raises a harsh-braking violation from measured g-force past the rule's threshold", async () => {
    await service.createRule("t1", { entity: "vehicles", name: "Brake", type: "harsh_braking", trigger: { thresholdG: 0.4 }, scope: "all_vehicles", severity: "high" });

    await fix("2026-11-23T10:00:00", 60);
    await fix("2026-11-23T10:00:01", 55);
    expect(repo.violations).toHaveLength(0);
    await fix("2026-11-23T10:00:02", 35);
    expect(repo.violations).toHaveLength(1);
    expect(repo.violations[0]).toMatchObject({ type: "harsh_braking", recordedValue: "0.57 g", threshold: "0.4 g" });
    expect(published).toHaveLength(1);
  });

  it("ignores paused rules and rules outside their schedule", async () => {
    await service.createRule("t1", { entity: "vehicles", name: "Off", type: "overspeeding", trigger: { speedKph: 100 }, scope: "all_vehicles", severity: "low", status: "inactive" });
    await service.createRule("t1", { entity: "vehicles", name: "Day only", type: "overspeeding", trigger: { speedKph: 100 }, scope: "all_vehicles", severity: "low", schedule: { mode: "scheduled", days: ["Mon"], start: "06:00", end: "18:00" } });

    await fix("2026-11-23T20:00:00", 150);
    expect(repo.violations).toHaveLength(0);
    await fix("2026-11-23T12:00:00", 150);
    expect(repo.violations.map((v) => v.ruleName)).toEqual(["Day only"]);
  });

  it("counts quota use and repeat offenders per driver", async () => {
    await service.createRule("t1", { entity: "drivers", name: "Braking", type: "harsh_braking", scope: "all_drivers", severity: "high", quota: 2, quotaPeriod: "monthly", repeatThreshold: 3 });
    const now = lagos("2026-11-23T12:00:00");
    for (let i = 0; i < 3; i += 1) {
      await service.onHarshEvent({ tenantId: "t1", type: "harsh_braking", vehicleId: "v1", driverId: "d1", latitude: null, longitude: null, at: lagos(`2026-11-2${i}T08:00:00`), sourceKey: `e${i}` });
    }

    const summary = await service.summary("t1", { entity: "drivers", from: lagos("2026-10-24T12:00:00"), page: 1, limit: 500 }, null, now);

    expect(summary).toMatchObject({ total: 3, subjectsWithViolations: 1, repeatOffenders: 1 });
    expect(summary.subjects[0]).toMatchObject({ subjectId: "d1", quota: { used: 3, quota: 2, exceeded: true }, repeatOffender: true });
  });

  it("counts every violation in the window however many there are, and pages the items", async () => {
    await service.createRule("t1", { entity: "vehicles", name: "Braking", type: "harsh_braking", scope: "all_vehicles", severity: "high", repeatThreshold: 50 });
    const now = lagos("2026-11-23T12:00:00");
    for (let i = 0; i < 520; i += 1) {
      const vehicleId = i % 2 ? "v1" : "v2";
      const at = new Date(lagos("2025-03-01T08:00:00").getTime() + i * 3_600_000);
      await service.onHarshEvent({ tenantId: "t1", type: "harsh_braking", vehicleId, driverId: null, latitude: 6.5, longitude: 3.4, at, sourceKey: `e${i}` });
    }
    await service.onHarshEvent({ tenantId: "t1", type: "harsh_braking", vehicleId: "v1", driverId: null, latitude: null, longitude: null, at: lagos("2026-11-20T08:00:00"), sourceKey: "late" });

    const lastYear = await service.summary("t1", { entity: "vehicles", from: lagos("2025-01-01T00:00:00"), to: lagos("2026-01-01T00:00:00"), page: 2, limit: 500 }, null, now);
    expect(lastYear).toMatchObject({ total: 520, subjectsWithViolations: 2, repeatOffenders: 0, itemsMeta: { total: 520, page: 2, totalPages: 2 } });
    expect(lastYear.items).toHaveLength(20);
    expect(lastYear.items[0]).toMatchObject({ placeName: "Lagos" });
    expect(lastYear.subjects[0]).toMatchObject({ total: 260, bySeverity: { high: 260, critical: 0 } });
    expect(lastYear.bySeverity).toMatchObject({ high: 520, critical: 0 });

    const oneVehicle = await service.summary("t1", { to: now, vehicleId: "v1", severity: "critical", page: 1, limit: 500 }, null, now);
    expect(oneVehicle).toMatchObject({ total: 261, subjectsWithViolations: 1, itemsMeta: { total: 0 } });

    const guest = await service.summary("t1", { entity: "vehicles", to: now, page: 1, limit: 500 }, { vehicles: new Set(["v2"]), drivers: new Set() }, now);
    expect(guest).toMatchObject({ total: 260, subjects: [{ subjectId: "v2" }] });
  });
});

describe("Cornering measured by tracking", () => {
  let repo: InMemoryViolationsRepository;
  let behaviour: Array<{ type: string; driverId: string | null }>;
  const make = (valhallaCorneringEnabled: boolean) => {
    repo = new InMemoryViolationsRepository();
    behaviour = [];
    const vehicles = { findById: async (id: string) => ({ id, assignedDriverId: "d1", ownerOperatorId: null }) } as never;
    const behavior = { recordEvent: async (_t: string, e: { type: string; driverId: string | null }) => (behaviour.push(e), { id: `e${behaviour.length}`, occurredAt: new Date().toISOString() }) } as never;
    const bus = { publish: async () => undefined } as never;
    return new ViolationsService(repo, vehicles, behavior, bus, undefined, { valhallaCorneringEnabled });
  };
  const at = (s: number) => new Date(Date.UTC(2026, 11, 16, 10, 0, s));
  const detection = (lateralG: number, s = 0) => ({ tenantId: "t1", vehicleId: "v1", lateralG, speedKph: 40, latitude: 6.5, longitude: 3.4, at: at(s) });
  const rule = { entity: "vehicles", name: "Cornering", type: "harsh_cornering", scope: "all_vehicles", severity: "high" } as const;

  it("reads a detection event and refuses one without a vehicle or a force", () => {
    expect(corneringFromEvent("t1", { vehicle_id: "v1", lateral_g: 0.42, speed_kph: 38, lat: 6.5, lng: 3.4, fix_time: "2026-12-16T10:00:05Z" }, "2026-12-16T10:00:07Z"))
      .toEqual({ tenantId: "t1", vehicleId: "v1", lateralG: 0.42, speedKph: 38, latitude: 6.5, longitude: 3.4, at: new Date("2026-12-16T10:00:05Z") });
    expect(corneringFromEvent("t1", { lateral_g: 0.42 }, "2026-12-16T10:00:07Z")).toBeNull();
    expect(corneringFromEvent("t1", { vehicle_id: "v1", lateral_g: "high" }, "2026-12-16T10:00:07Z")).toBeNull();
  });

  it("raises rules whose threshold the measured force reaches, once per turn", async () => {
    const service = make(true);
    await service.createRule("t1", { ...rule, name: "Strict", trigger: { thresholdG: 0.3 } });
    await service.createRule("t1", { ...rule, name: "Lenient", trigger: { thresholdG: 0.5 } });

    await service.onCorneringDetected(detection(0.42));
    await service.onCorneringDetected(detection(0.42));

    expect(repo.violations.map((v) => [v.ruleName, v.recordedValue])).toEqual([["Strict", "0.42 g"]]);
    expect(behaviour[0]).toMatchObject({ type: "harsh_cornering", driverId: "d1" });
  });

  it("stops the GPS-only cornering estimate but keeps measured braking", async () => {
    const service = make(true);
    await service.createRule("t1", { ...rule, trigger: { thresholdG: 0.3 } });
    await service.createRule("t1", { ...rule, name: "Brake", type: "harsh_braking", trigger: { thresholdG: 0.4 } });
    const fix = (s: number, speedKph: number, heading: number) => service.onFix({ tenantId: "t1", vehicleId: "v1", speedKph, heading, latitude: 6.5, longitude: 3.4, at: at(s) });

    await fix(0, 60, 0);
    await fix(1, 35, 40);

    expect(repo.violations.map((v) => v.type)).toEqual(["harsh_braking"]);
  });

  it("ignores detections and keeps the GPS estimate while the switch is off", async () => {
    const service = make(false);
    await service.createRule("t1", { ...rule, trigger: { thresholdG: 0.3 } });

    await service.onCorneringDetected(detection(0.9));
    expect(repo.violations).toHaveLength(0);

    await service.onFix({ tenantId: "t1", vehicleId: "v1", speedKph: 36, heading: 350, latitude: 6.5, longitude: 3.4, at: at(0) });
    await service.onFix({ tenantId: "t1", vehicleId: "v1", speedKph: 36, heading: 20, latitude: 6.5, longitude: 3.4, at: at(1) });
    expect(repo.violations.map((v) => v.type)).toEqual(["harsh_cornering"]);
  });
});
