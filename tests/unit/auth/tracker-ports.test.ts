import { describe, expect, it, vi } from "vitest";
import { TrackerPortsService } from "@auth/installation/application/services/tracker-ports.service";
import { TrackerConnectionsService } from "@auth/installation/application/services/tracker-connections.service";
import { SqlTrackerConnectionStore } from "@auth/installation/infrastructure/tracker-connections/sql-tracker-connection.store";
import { activePorts, heldPorts, installerPort, rotate, rotationDue, type TrackerPortSettings } from "@auth/installation/domain/tracker-ports";
import { InstallationJobConflictError, InstallationJobNotFoundError } from "@auth/installation/domain/installation-job.errors";
import { AdminTrackerPortsUseCases } from "@auth/installation/application/use-cases/admin-tracker-ports.use-cases";
import { proxyTokenMatches } from "../../../apps/auth/src/internal-tracker-ports.controller";

const NOW = new Date("2026-12-16T12:00:00Z");
const HOURS = (h: number) => new Date(NOW.getTime() + h * 3_600_000);

const settings = (overrides: Partial<TrackerPortSettings> = {}): TrackerPortSettings => ({
  rangeStart: 5100, rangeEnd: 5131, poolPorts: [5100, 5101, 5102, 5103], enrolmentPort: 5117, previousEnrolmentPort: null,
  rotatedAt: NOW, rotationIntervalMinutes: 1440, graceMinutes: 120, ...overrides,
});

describe("rotating the enrolment port", () => {
  it("picks a free port outside the pool, keeps the old one for the grace window, then drops it", async () => {
    let stored = settings();
    const store = {
      settings: vi.fn(async () => stored),
      saveRotation: vi.fn(async (next: TrackerPortSettings, seen: Date | null) => {
        if (seen?.getTime() !== stored.rotatedAt?.getTime()) return false;
        stored = next;
        return true;
      }),
      assignPoolPort: vi.fn(), poolUsage: vi.fn(), fleetDeviceByImei: vi.fn(),
    };
    const config = { persistence: { backend: "in-memory" }, trackerProxy: { enabled: true, directPort: 5023 } };
    const service = new TrackerPortsService(config as never, store as never);

    await service.rotateIfDue(HOURS(23));
    expect(store.saveRotation).not.toHaveBeenCalled();

    const next = (await service.rotateIfDue(HOURS(24)))!;
    expect(next.previousEnrolmentPort).toBe(5117);
    expect(next.enrolmentPort).not.toBe(5117);
    expect(next.enrolmentPort).toBeGreaterThanOrEqual(5104);
    expect(next.enrolmentPort).toBeLessThanOrEqual(5131);
    expect(activePorts(next, HOURS(25))).toEqual([5100, 5101, 5102, 5103, ...[next.enrolmentPort!, 5117].sort((a, b) => a - b)]);
    expect(activePorts(next, HOURS(26))).toEqual([5100, 5101, 5102, 5103, next.enrolmentPort]);
    expect((await service.proxyPorts(HOURS(26)))?.enrolling).toEqual([next.enrolmentPort]);
  });

  it("never reuses a pool port or an enrolment port still accepted", () => {
    const s = settings({ rangeEnd: 5106, enrolmentPort: 5104, previousEnrolmentPort: 5105 });
    expect(rotate(s, NOW, () => 0).enrolmentPort).toBe(5106);
    expect(rotate(s, NOW, () => 0.99).enrolmentPort).toBe(5106);
    expect(rotationDue(settings({ enrolmentPort: null }), NOW)).toBe(true);
  });

  it("gives installers the enrolment port only for models on Traccar's GT06 port or none", () => {
    const proxy = { enrolmentPort: 5117, enrolling: [5117], maskPorts: [5117, 5100, 5023], directPort: 5023 };
    expect(installerPort(null, proxy)).toBe(5117);
    expect(installerPort(5023, proxy)).toBe(5117);
    expect(installerPort(5027, proxy)).toBe(5027);
    expect(installerPort(5023, null)).toBe(5023);
  });
});

const IMEI = "358657106993442";
const MIN = (m: number) => new Date(NOW.getTime() + m * 60_000);
const RANGES = {
  interval_moving: { recommended: 30, min: 10, max: 60, unit: "seconds" as const },
  interval_parked: { recommended: 300, min: 60, max: 3600, unit: "seconds" as const },
  heartbeat_minutes: { recommended: 3, min: 1, max: 10, unit: "minutes" as const },
};

function connections(mode: "off" | "log" | "enforce" = "enforce") {
  const config = {
    persistence: { backend: "in-memory" },
    fleet: { telemetryIngestHost: "track.fleetpro.ng" },
    trackerSetup: {
      ranges: RANGES, apn: "web.gprs.mtnnigeria.net", allowedApns: ["web.gprs.mtnnigeria.net"], allowedMcc: "621", allowedMncs: ["30"],
      iccidPrefix: "8923401", carrierCheck: mode, intervalMovingSeconds: 30, intervalParkedSeconds: 300, heartbeatMinutes: 3,
    },
  };
  const store = new SqlTrackerConnectionStore(config as never);
  vi.spyOn(store, "serverSetupFor").mockResolvedValue({
    fleetDeviceId: "dev-1", manufacturer: "CNCOTE", model: "TK003", partnerId: "partner-1",
    serverSetup: "SERVER,1,{server_address},{server_port},0#", settingsRead: "PARAM#",
    overrides: { intervalMovingSeconds: null, intervalParkedSeconds: null, heartbeatMinutes: null, apn: null },
  });
  const ports = { settings: vi.fn(async () => settings()), poolPortFor: vi.fn(async () => 5102) };
  const link = {
    state: vi.fn(async () => ({ configured: true, online: true, gpsFix: null, replies: [] as { text: string; at: Date }[] })),
    send: vi.fn(async (_imei: string, _command: string) => ({ sent: true, queued: false, reason: null as string | null })),
  };
  const alerts = { raise: vi.fn(async (_alert: Record<string, unknown>) => undefined) };
  const service = new TrackerConnectionsService(config as never, store, ports as never, link, undefined, alerts as never);
  return { service, store, link, alerts, ports };
}

describe("moving a tracker from its enrolment port to its pool port", () => {
  it("sends the model's server setup with the pool port when the proxy sees it on an enrolment port", async () => {
    const h = connections();
    await h.service.record({ imei: IMEI, port: 5117, at: NOW.toISOString() }, NOW);

    expect(h.ports.poolPortFor).toHaveBeenCalledWith("dev-1", IMEI);
    expect(h.link.send).toHaveBeenCalledWith(IMEI, "SERVER,1,track.fleetpro.ng,5102,0#");
    expect(await h.store.get(IMEI)).toMatchObject({ port: 5117, onPermanentPort: false, moveAttempts: 1, movedAt: null });
    expect(await h.service.onPermanentPort(IMEI)).toBe(false);
  });

  it("counts the move done only when a later connection arrives on the pool port", async () => {
    const h = connections();
    await h.service.record({ imei: IMEI, port: 5117, at: NOW.toISOString() }, NOW);
    await h.service.record({ imei: IMEI, port: 5102, at: MIN(2).toISOString() }, MIN(2));

    expect(await h.store.get(IMEI)).toMatchObject({ onPermanentPort: true, movedAt: MIN(2) });
    expect(await h.service.onPermanentPort(IMEI)).toBe(true);
    expect(await h.service.onPermanentPort("358657106990000")).toBeNull();
  });

  it("re-sends every 30 minutes, six times in all, then alerts staff once", async () => {
    const h = connections();
    await h.service.record({ imei: IMEI, port: 5117, at: NOW.toISOString() }, NOW);
    await h.service.sweep(MIN(10));
    expect(h.link.send).toHaveBeenCalledTimes(1);
    for (let i = 1; i <= 6; i++) {
      await h.store.patch(IMEI, { at: MIN(30 * i) });
      await h.service.sweep(MIN(30 * i));
    }
    expect(h.link.send.mock.calls.filter(([, c]) => String(c).startsWith("SERVER"))).toHaveLength(6);
    expect(h.alerts.raise).toHaveBeenCalledTimes(1);
    expect(h.alerts.raise.mock.calls[0]![0]).toMatchObject({ alertType: "installation_issues", subject: expect.stringContaining("3442") });
    await h.service.sweep(MIN(400));
    expect(h.alerts.raise).toHaveBeenCalledTimes(1);
  });

  it("moves a re-fitted tracker again when it turns up on an enrolment port after its move", async () => {
    const h = connections();
    await h.service.record({ imei: IMEI, port: 5117, at: NOW.toISOString() }, NOW);
    await h.service.record({ imei: IMEI, port: 5102, at: MIN(2).toISOString() }, MIN(2));
    await h.service.record({ imei: IMEI, port: 5117, at: HOURS(48).toISOString() }, HOURS(48));

    expect(await h.store.get(IMEI)).toMatchObject({ onPermanentPort: false, movedAt: null, moveAttempts: 1, moveAlertedAt: null, lastMoveAt: HOURS(48) });
    expect(h.link.send.mock.calls.filter(([, c]) => String(c).startsWith("SERVER"))).toHaveLength(2);
  });

  it("keeps counting attempts while an un-moved tracker keeps reconnecting on the enrolment port", async () => {
    const h = connections();
    await h.service.record({ imei: IMEI, port: 5117, at: NOW.toISOString() }, NOW);
    await h.service.record({ imei: IMEI, port: 5117, at: MIN(31).toISOString() }, MIN(31));
    expect(await h.store.get(IMEI)).toMatchObject({ moveAttempts: 2, movedAt: null });
  });

  it("sends the model's own setup values in the move", async () => {
    const h = connections();
    vi.mocked(h.store.serverSetupFor).mockResolvedValue({
      fleetDeviceId: "dev-1", manufacturer: "CNCOTE", model: "TK003", partnerId: null,
      serverSetup: "SERVER,1,{server_address},{server_port},{interval_moving},{heartbeat_minutes}#", settingsRead: null,
      overrides: { intervalMovingSeconds: 20, intervalParkedSeconds: null, heartbeatMinutes: 5, apn: null },
    });
    await h.service.record({ imei: IMEI, port: 5117, at: NOW.toISOString() }, NOW);
    expect(h.link.send).toHaveBeenCalledWith(IMEI, "SERVER,1,track.fleetpro.ng,5102,20,5#");
  });

  it("re-sends and alerts on a staff move for a tracker the proxy never saw", async () => {
    const h = connections();
    await h.service.moveNow(IMEI, NOW);
    for (let i = 1; i <= 6; i++) await h.service.sweep(MIN(30 * i));
    expect(h.link.send.mock.calls.filter(([, c]) => String(c).startsWith("SERVER"))).toHaveLength(6);
    expect(h.alerts.raise).toHaveBeenCalledTimes(1);
  });

  it("holds every port an un-moved tracker is on, however long ago it was seen", async () => {
    const store = { settings: vi.fn(async () => settings()), unmovedPorts: vi.fn(async () => [5105]) };
    const service = new TrackerPortsService({ persistence: { backend: "in-memory" } } as never, store as never);
    expect(await service.unmovedPorts()).toEqual([5105]);
    expect(store.unmovedPorts).toHaveBeenCalledWith();
  });

  it("keeps an old enrolment port open while an un-moved tracker uses it, and never rotates onto it", () => {
    const s = settings({ enrolmentPort: 5104, previousEnrolmentPort: null, rangeEnd: 5106 });
    expect(heldPorts(s, NOW, [5105, 5100, 5999])).toEqual([5105]);
    expect(activePorts(s, NOW, [5105])).toEqual([5100, 5101, 5102, 5103, 5104, 5105]);
    expect(rotate(s, NOW, () => 0, [5105]).enrolmentPort).toBe(5106);
    expect(rotate(settings({ enrolmentPort: 5104, rangeEnd: 5105 }), NOW, () => 0, [5105])).toMatchObject({ enrolmentPort: 5104, rotatedAt: NOW });
  });

  it("takes connection reports only with the proxy token", () => {
    expect(proxyTokenMatches("secret-token", "secret-token")).toBe(true);
    expect(proxyTokenMatches("secret-token", "secret-tokem")).toBe(false);
    expect(proxyTokenMatches("", "")).toBe(false);
    expect(proxyTokenMatches("secret-token", undefined)).toBe(false);
  });

  it("refuses a malformed connection report", async () => {
    const h = connections();
    await expect(h.service.record({ imei: "12", port: 5117, at: NOW.toISOString() })).rejects.toThrow("imei");
    await expect(h.service.record({ imei: IMEI, port: 0, at: NOW.toISOString() })).rejects.toThrow("port");
    await expect(h.service.record({ imei: IMEI, port: 5117, at: "yesterday" })).rejects.toThrow("at must");
  });
});

const cellReport = (mcc: number, mnc: number, iccid: string | null = null) => ({
  configured: true, known: true, online: true, lastUpdate: NOW,
  reports: [{ at: NOW, fixTime: NOW, valid: true, ignition: false, externalPower: true, signal: 4, satellites: 8, iccid, cells: [{ mcc, mnc }] }],
});

describe("the carrier check", () => {
  it("passes MTN Nigeria and sends the APN probe once", async () => {
    const h = connections();
    expect(await h.service.evaluateCarrier(IMEI, cellReport(621, 30), NOW)).toEqual({ carrier: "mtn", blocked: false });
    await h.service.evaluateCarrier(IMEI, cellReport(621, 30), MIN(5));
    expect(h.link.send.mock.calls.filter(([, c]) => c === "PARAM#")).toHaveLength(1);
  });

  it("blocks another network when enforced, and only logs otherwise", async () => {
    const enforced = connections("enforce");
    expect(await enforced.service.evaluateCarrier(IMEI, cellReport(621, 20), NOW)).toEqual({ carrier: "other", blocked: true });
    expect(await enforced.store.get(IMEI)).toMatchObject({ carrier: "other", carrierDetail: "MCC 621 MNC 20", carrierBlockReason: "Network MCC 621 MNC 20" });
    const logged = connections("log");
    expect(await logged.service.evaluateCarrier(IMEI, cellReport(621, 20), NOW)).toEqual({ carrier: "other", blocked: false });
    const off = connections("off");
    expect(await off.service.evaluateCarrier(IMEI, cellReport(621, 20), NOW)).toEqual({ carrier: null, blocked: false });
  });

  it("leaves a tracker with no cell data unknown, and blocks a foreign ICCID", async () => {
    const h = connections();
    expect(await h.service.evaluateCarrier(IMEI, { ...cellReport(621, 30), reports: [] }, NOW)).toEqual({ carrier: "unknown", blocked: false });
    const foreign = { ...cellReport(621, 30, "8923420000000000000"), reports: cellReport(621, 30, "8923420000000000000").reports.map((r) => ({ ...r, cells: [] })) };
    expect((await h.service.evaluateCarrier(IMEI, foreign, NOW)).blocked).toBe(true);
  });

  it("blocks when the APN probe reply names another APN", async () => {
    const h = connections();
    await h.service.evaluateCarrier(IMEI, cellReport(621, 30), NOW);
    h.link.state.mockResolvedValue({ configured: true, online: true, gpsFix: null, replies: [{ text: "APN:internet.ng,,;SERVER,1", at: MIN(1) }] });
    await h.service.sweep(MIN(2));
    expect(await h.store.get(IMEI)).toMatchObject({ apnReported: "internet.ng", carrierBlockReason: "APN internet.ng is not the MTN APN" });
  });

  it("is not blocked again for the reason staff cleared, but is for new evidence", async () => {
    const h = connections();
    await h.service.evaluateCarrier(IMEI, cellReport(621, 20), NOW);
    await h.service.clearBlock(IMEI, "staff-1", MIN(1));
    expect(await h.service.evaluateCarrier(IMEI, cellReport(621, 20), MIN(2))).toEqual({ carrier: "other", blocked: false });
    expect((await h.service.adminView(IMEI)).carrier).toMatchObject({ blocked: false, clearedBy: "staff-1", clearedReason: "Network MCC 621 MNC 20" });

    expect(await h.service.evaluateCarrier(IMEI, cellReport(624, 1), MIN(3))).toEqual({ carrier: "other", blocked: true });
    expect(await h.store.get(IMEI)).toMatchObject({ carrierBlockReason: "Network MCC 624 MNC 1" });
  });

  it("blocks and notifies once when checks race, and probes the APN once", async () => {
    const h = connections();
    const notify = vi.spyOn(h.service as never, "notifyBlocked").mockResolvedValue(undefined as never);
    const results = await Promise.all([1, 2, 3].map(() => h.service.evaluateCarrier(IMEI, cellReport(621, 20), NOW)));
    expect(results.every((r) => r.blocked)).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);

    const mtn = connections();
    await Promise.all([1, 2, 3].map(() => mtn.service.evaluateCarrier("358657106990000", cellReport(621, 30), NOW)));
    expect(mtn.link.send.mock.calls.filter(([, c]) => c === "PARAM#")).toHaveLength(1);
  });
});

describe("staff querying a tracker over data", () => {
  const model = (command: string | null) => ({
    fleetDeviceId: "dev-1", manufacturer: "CNCOTE", model: "TK003", partnerId: "partner-1", command,
    overrides: { intervalMovingSeconds: null, intervalParkedSeconds: null, heartbeatMinutes: null, apn: null },
  });

  it("sends exactly the model's settings or location command", async () => {
    const h = connections();
    const lookup = vi.spyOn(h.store, "commandFor").mockResolvedValue(model("PARAM#"));
    const result = await h.service.query(IMEI, "settings_read", NOW);
    expect(lookup).toHaveBeenCalledWith(IMEI, "settings_read");
    expect(h.link.send).toHaveBeenCalledWith(IMEI, "PARAM#");
    expect(result).toMatchObject({ sent: true, queued: false, reason: null, command: "PARAM#", sentAt: NOW.toISOString() });

    lookup.mockResolvedValue(model("WHERE#"));
    await h.service.query(IMEI, "location", NOW);
    expect(h.link.send).toHaveBeenLastCalledWith(IMEI, "WHERE#");
  });

  it("never sends any other purpose", async () => {
    const h = connections();
    const lookup = vi.spyOn(h.store, "commandFor").mockResolvedValue(model("SERVER,1,1.2.3.4,5023,0#"));
    for (const purpose of ["server_setup", "engine_cut", "engine_restore", "restart", "apn", undefined, "SETTINGS_READ"]) {
      await expect(h.service.query(IMEI, purpose, NOW)).rejects.toThrow("purpose must be one of: settings_read, location");
    }
    expect(lookup).not.toHaveBeenCalled();
    expect(h.link.send).not.toHaveBeenCalled();
  });

  it("refuses with 409 when the model has no such command or it has placeholders, and 404 for an unknown tracker", async () => {
    const h = connections();
    const lookup = vi.spyOn(h.store, "commandFor").mockResolvedValue(model(null));
    await expect(h.service.query(IMEI, "location", NOW)).rejects.toBeInstanceOf(InstallationJobConflictError);
    lookup.mockResolvedValue(model("PARAM,{password}#"));
    await expect(h.service.query(IMEI, "settings_read", NOW)).rejects.toThrow("needs values filled in");
    lookup.mockResolvedValue(null);
    await expect(h.service.query(IMEI, "location", NOW)).rejects.toBeInstanceOf(InstallationJobNotFoundError);
    expect(h.link.send).not.toHaveBeenCalled();
  });

  it("returns the tracker's replies since a time", async () => {
    const h = connections();
    h.link.state.mockResolvedValue({
      configured: true, online: true, gpsFix: { valid: true, fixTime: NOW } as never, replies: [{ text: "APN:web.gprs.mtnnigeria.net", at: MIN(1) }],
    });
    expect(await h.service.replies(IMEI, NOW.toISOString())).toEqual({
      reachable: true, online: true, gpsFix: { valid: true, fixTime: NOW.toISOString() },
      replies: [{ text: "APN:web.gprs.mtnnigeria.net", at: MIN(1).toISOString() }],
    });
    expect(h.link.state).toHaveBeenLastCalledWith(IMEI, NOW);
    await expect(h.service.replies(IMEI, "yesterday")).rejects.toThrow("since must be an ISO date");
    h.link.state.mockResolvedValue(null as never);
    expect(await h.service.replies(IMEI, undefined)).toEqual({ reachable: false, replies: [], online: false, gpsFix: null });
  });
});

describe("the admin query endpoint", () => {
  function admin(permissions: string[]) {
    const connections = {
      query: vi.fn(async () => ({ sent: true, queued: false, reason: null, command: "WHERE#", sentAt: NOW.toISOString(), fleetDeviceId: "dev-1" })),
      replies: vi.fn(async () => ({ reachable: true, replies: [], online: true, gpsFix: null })),
    };
    const tokens = { resolveAccessToken: () => ({ id: "staff-1", email: "ops@fleetpro.ng", role: "PLATFORM_ADMIN" }) };
    const access = { resolve: vi.fn(async () => ({ active: true, portal: "admin", permissions })) };
    const activity = { record: vi.fn(async (_entry: Record<string, unknown>) => undefined) };
    const uc = new AdminTrackerPortsUseCases({} as never, connections as never, tokens as never, {} as never, access as never, activity as never);
    return { uc, connections, activity };
  }

  it("needs manage, records the send, and never returns the fleet device id", async () => {
    const h = admin(["admin.installations.manage"]);
    expect(await h.uc.query("t", ` ${IMEI} `, "location")).toEqual({ sent: true, queued: false, reason: null, command: "WHERE#", sentAt: NOW.toISOString() });
    expect(h.connections.query).toHaveBeenCalledWith(IMEI, "location");
    expect(h.activity.record.mock.calls[0]![0]).toMatchObject({ action: "system.device.query_sent", entityId: "dev-1", actorId: "staff-1" });

    const reader = admin(["admin.installations.read"]);
    await expect(reader.uc.query("t", IMEI, "location")).rejects.toThrow();
    expect(reader.connections.query).not.toHaveBeenCalled();
    await reader.uc.replies("t", IMEI, NOW.toISOString());
    expect(reader.connections.replies).toHaveBeenCalledWith(IMEI, NOW.toISOString());
  });
});
