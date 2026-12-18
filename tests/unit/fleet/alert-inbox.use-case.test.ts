import { describe, expect, it } from "vitest";
import { alertReason } from "../../../apps/fleet/src/alert-detail.service";
import { AlertInboxUseCase } from "../../../apps/fleet/src/contexts/fleet/alerts/application/alert-inbox.use-case";
import { Alert, type AlertStatus } from "../../../apps/fleet/src/contexts/fleet/alerts/domain/alert.entity";
import { InMemoryAlertInboxRepository } from "../../../apps/fleet/src/contexts/fleet/alerts/infrastructure/in-memory-alert-inbox.repository";
import { InMemoryAlertRepository } from "../../../apps/fleet/src/contexts/fleet/alerts/infrastructure/in-memory-alert.repository";

const NOW = new Date("2026-12-18T12:00:00.000Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

function alert(id: string, opts: { vehicleId?: string; status?: AlertStatus; at?: Date; type?: string } = {}) {
  return Alert.create({
    id, tenantId: "t1", type: opts.type ?? "geofence_exit", severity: "low", status: opts.status ?? "open",
    vehicleId: opts.vehicleId ?? "v1", jobId: null, details: {}, triggeredAt: opts.at ?? minutesAgo(5),
    acknowledgedAt: null, resolvedAt: null, escalatedAt: null, acknowledgedBy: null, resolvedBy: null,
  });
}

async function setup() {
  const alerts = new InMemoryAlertRepository();
  await alerts.save(alert("a1", { at: minutesAgo(1) }));
  await alerts.save(alert("a2", { at: minutesAgo(2), status: "acknowledged" }));
  await alerts.save(alert("a3", { at: minutesAgo(3), status: "resolved" }));
  await alerts.save(alert("a4", { at: minutesAgo(60 * 24 * 40) }));
  await alerts.save(alert("a5", { at: minutesAgo(4), vehicleId: "v2" }));
  return new AlertInboxUseCase(alerts, new InMemoryAlertInboxRepository());
}

describe("AlertInboxUseCase", () => {
  it("lists unresolved recent alerts, newest first, all unread", async () => {
    const inbox = await setup();
    const result = await inbox.list("t1", "u1", null, 20, NOW);
    expect(result.items.map((e) => e.alert.id)).toEqual(["a1", "a2", "a5"]);
    expect(result).toMatchObject({ total: 3, unread: 3 });
  });

  it("keeps read marks per person and scopes an owner operator to their vehicles", async () => {
    const inbox = await setup();
    await inbox.markRead("t1", "u1", null, ["a1"], NOW);
    expect((await inbox.list("t1", "u1", null, 20, NOW)).unread).toBe(2);
    expect((await inbox.list("t1", "u2", null, 20, NOW)).unread).toBe(3);
    expect((await inbox.list("t1", "u1", new Set(["v2"]), 20, NOW)).items.map((e) => e.alert.id)).toEqual(["a5"]);
  });

  it("marks every bell alert read without ids, ignoring ids out of scope", async () => {
    const inbox = await setup();
    expect(await inbox.markRead("t1", "u1", new Set(["v1"]), ["a5", "missing"], NOW)).toEqual({ marked: 0 });
    expect(await inbox.markRead("t1", "u1", null, undefined, NOW)).toEqual({ marked: 3 });
    expect((await inbox.list("t1", "u1", null, 20, NOW)).unread).toBe(0);
    expect(await inbox.isRead("t1", "u1", "a2")).toBe(true);
  });

  it("clears alerts from one person's bell only", async () => {
    const inbox = await setup();
    await inbox.clear("t1", "u1", null, ["a1"], NOW);
    expect((await inbox.list("t1", "u1", null, 20, NOW)).items.map((e) => e.alert.id)).toEqual(["a2", "a5"]);
    await inbox.clear("t1", "u1", null, undefined, NOW);
    expect((await inbox.list("t1", "u1", null, 20, NOW)).total).toBe(0);
    expect((await inbox.list("t1", "u2", null, 20, NOW)).total).toBe(3);
  });
});

describe("alertReason", () => {
  const zone = { id: "z1", name: "Apapa Port", category: "depot", entryAlerts: true, exitAlerts: true, dwellMinutes: 30, speedLimitKph: 40 };

  it("explains zone alerts from the zone settings", () => {
    expect(alertReason({ type: "geofence_exit", details: {} }, zone, null)).toBe("The vehicle left Apapa Port, which has exit alerts on.");
    expect(alertReason({ type: "geofence_speeding", details: { speedKph: 61.4, limitKph: 40 } }, zone, null))
      .toBe("Apapa Port has a 40 km/h speed limit; the vehicle was doing 61 km/h.");
  });

  it("explains a violation from its rule", () => {
    expect(alertReason({ type: "violation", details: {} }, null, {
      id: "x", ruleId: "r", ruleName: "test pilots", ruleType: "overspeeding", ruleTypeLabel: "Overspeeding",
      ruleDescription: null, threshold: "80 km/h", recordedValue: "95 km/h", occurredAt: NOW.toISOString(), status: "open",
    })).toBe("Rule \"test pilots\" (Overspeeding) is set to 80 km/h; the vehicle recorded 95 km/h.");
  });

  it("does not repeat the rule type when the rule is named after it", () => {
    expect(alertReason({ type: "violation", details: {} }, null, {
      id: "x", ruleId: "r", ruleName: "Overspeeding", ruleType: "overspeeding", ruleTypeLabel: "Overspeeding",
      ruleDescription: null, threshold: "30 km/h", recordedValue: "39 km/h", occurredAt: NOW.toISOString(), status: "open",
    })).toBe("Rule \"Overspeeding\" is set to 30 km/h; the vehicle recorded 39 km/h.");
  });
});
