import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryInstallationOrderRepository,
  InMemoryInstallerRepository,
  InstallationJobConflictError,
  InstallationJobNotFoundError,
  InstallerDeviceCommandsUseCases,
  type StoredInstaller,
} from "@auth/installation";
import type { StoredInstallationOrder } from "@auth/installation/domain/installation-order.repository";
import type { DeviceCommandSend } from "@auth/installation/domain/ports/device-command-log.port";
import {
  DeviceCommandError,
  checkedSimNumber,
  fillCommand,
  inputsFor,
  redact,
  savedCommand,
  SERVER_DETAILS_MISSING,
} from "@auth/installation/domain/device-command";
import { installerPort } from "@auth/installation/domain/tracker-ports";
import { setupSteps, toSendView, withInputs } from "@auth/installation/application/use-cases/installer-device-commands.use-cases";
import { ServerDetailsAlert } from "@auth/installation/application/services/server-details-alert.service";
import { DeviceCheckUseCases, toInstallerCheckView } from "@auth/installation/application/use-cases/device-check.use-cases";
import { hasRecentFix, smsUri } from "@auth/installation/domain/device-check";
import { CARRIER_BLOCK_MESSAGE, judgeTelemetry, telemetryFacts, type DeviceTelemetry, type TelemetryReport } from "@auth/installation/domain/device-telemetry";

const NOW = new Date("2026-12-15T21:00:00Z");
const SYSTEM = { server_address: "track.fleetpro.ng", server_port: "5023", imei: "358657106993442", password: null };
const SERVER = "SERVER,0,{server_address},{server_port},0#";

describe("filling a device command", () => {
  it("fills system values and asks for the rest", () => {
    expect(fillCommand(SERVER, SYSTEM)).toBe("SERVER,0,track.fleetpro.ng,5023,0#");
    expect(inputsFor("APN,{apn},{imei}#", SYSTEM)).toEqual(["apn"]);
    expect(fillCommand("APN,{apn}#", SYSTEM, { apn: " web.gprs.mtnnigeria.net " })).toBe("APN,web.gprs.mtnnigeria.net#");
  });

  it("never asks the installer for the server address or port, even when the platform has none", () => {
    const noHost = { ...SYSTEM, server_address: null, server_port: null };
    expect(inputsFor(SERVER, noHost)).toEqual([]);
    expect(inputsFor("SERVER,{server_ip},{port}#", noHost)).toEqual([]);
    expect(() => fillCommand(SERVER, noHost, { server_address: "1.2.3.4", server_port: "5023" })).toThrow(SERVER_DETAILS_MISSING);
  });

  it("falls back to Traccar's direct port when there is no proxy and no model port", () => {
    const proxy = { enrolmentPort: 5117, enrolling: [5117], maskPorts: [5117], directPort: 5023 };
    expect(installerPort(null, null, 5023)).toBe(5023);
    expect(installerPort(5027, null, 5023)).toBe(5027);
    expect(installerPort(null, proxy, 5023)).toBe(5117);
  });

  it("refuses values that could change the command", () => {
    expect(() => fillCommand("APN,{apn}#", SYSTEM, { apn: "x#RESET" })).toThrow(DeviceCommandError);
    expect(() => fillCommand("APN,{apn}#", SYSTEM, { apn: "a b" })).toThrow(DeviceCommandError);
  });

  it("only sends commands the partner saved", () => {
    const saved = [{ command: "HBT#" }, { command: SERVER }];
    expect(savedCommand(saved, ` ${SERVER} `)).toBe(SERVER);
    expect(() => savedCommand(saved, "FACTORY#")).toThrow("This command is not one the device partner saved for this model");
    expect(() => savedCommand(saved, undefined)).toThrow(DeviceCommandError);
  });

  it("normalises SIM numbers", () => {
    expect(checkedSimNumber("0803 123 4567")).toBe("+2348031234567");
    expect(checkedSimNumber("2348031234567")).toBe("+2348031234567");
    expect(checkedSimNumber("")).toBeNull();
    expect(() => checkedSimNumber("12ab")).toThrow(DeviceCommandError);
  });

  it("masks the SMS password in what it records", () => {
    expect(redact("PWD,123456,SERVER#", "123456")).toBe("PWD,••••,SERVER#");
    expect(redact("HBT#", null)).toBe("HBT#");
  });

  it("tells the installer which values to type per command", () => {
    const guide = { manufacturer: "CNCOTE", model: "TK003", serverPort: null, smsPasswordSet: true, setupSequence: [], wiringNotes: null, installGuide: null, commands: [{ name: "Server", command: SERVER, description: null }] };
    expect(withInputs([guide] as never, "track.fleetpro.ng")[0]!.commands[0]!.inputs).toEqual([]);
    expect(withInputs([guide] as never, "track.fleetpro.ng", null, 5023)[0]!.commands[0]!.inputs).toEqual([]);
  });

  it("never gives the installer the server port or a typed server address", () => {
    const guide = {
      manufacturer: "CNCOTE", model: "TK003", serverPort: 5023, smsPasswordSet: false, setupSequence: ["SERVER,0,track.fleetpro.ng,5023,0#"],
      wiringNotes: null, installGuide: "Point it at track.fleetpro.ng", commands: [{ name: "Server", command: "SERVER,0,track.fleetpro.ng,5023,0#", description: null }],
    };
    const [shown] = withInputs([guide] as never, "track.fleetpro.ng");
    expect(shown).not.toHaveProperty("serverPort");
    expect(shown!.commands[0]!.command).toBe(SERVER);
    expect(shown!.setupSequence).toEqual([SERVER]);
    expect(shown!.installGuide).toBe("Point it at {server_address}");
    expect(savedCommand(guide.commands, SERVER, { host: "track.fleetpro.ng", port: 5023 })).toBe(SERVER);
  });

  it("shows a send by its saved name and hides replies that show the server", () => {
    const endpoint = { host: "track.fleetpro.ng", port: 5023 };
    const base = { id: "s", orderId: "job-1", assignmentId: "unit-1", via: "gprs" as const, status: "replied" as const, replyAt: null, error: null, sentBy: null, sentAt: NOW };
    const commands = [{ name: "Point at server", command: SERVER }];
    expect(toSendView({ ...base, command: "SERVER,0,track.fleetpro.ng,5023,0#", reply: "OK" }, endpoint, commands))
      .toMatchObject({ command: "Point at server", reply: "OK", replyHidden: false });
    expect(toSendView({ ...base, command: "SERVER,0,track.fleetpro.ng,5023,0#", reply: null }, endpoint))
      .toMatchObject({ command: "Server settings" });
    expect(toSendView({ ...base, command: "GPRSSET#", reply: SAMPLE }, endpoint)).toMatchObject({ command: "GPRSSET#", reply: null, replyHidden: true });
  });
});

function installer(id: string, partnerId: string | null = "partner-1"): StoredInstaller {
  return {
    id, userId: `user-${id}`, partnerId, code: `INS-${id}`, firstName: id, lastName: "Installer", fullName: `${id} Installer`,
    email: `${id}@fieldops.ng`, phoneNumber: "+2348031234567", team: "", state: "Lagos", city: "Ikeja", serviceAreas: ["Lagos"],
    capabilities: ["device_installation"], photoKey: null, notificationPreferences: null, displayPreferences: null,
    availability: "available", availabilityChangedAt: null, status: "active", maxActiveJobs: 3, lastActivityAt: null, createdAt: NOW, updatedAt: NOW,
  };
}

function order(overrides: Partial<StoredInstallationOrder> = {}): StoredInstallationOrder {
  return {
    id: "job-1", orderNumber: "FL-1012", reminderSentAt: null, applicationId: null, tenantId: "tenant-1",
    scheduledDate: new Date("2026-12-15T00:00:00Z"), timeSlot: "afternoon", addressLine: "Obafemi Awolowo Way", city: "Ikeja",
    state: "Lagos", siteContactName: "Ada", siteContactPhone: "+2347014452219", notes: null, installerNotes: null,
    installerId: "victor", status: "in_progress", preExceptionStatus: null, assignedAt: NOW, acceptedAt: NOW, startedAt: NOW,
    issueReportedAt: null, completedAt: null, cancelledAt: null, createdAt: NOW, updatedAt: NOW, ...overrides,
  };
}

async function harness(orderOverrides: Partial<StoredInstallationOrder> = {}, host = "track.fleetpro.ng", serverPort: number | null = 5023) {
  const installers = new InMemoryInstallerRepository();
  const orders = new InMemoryInstallationOrderRepository();
  await installers.save(installer("victor"));
  await installers.save(installer("bola"));
  await orders.save(order(orderOverrides));
  await orders.replaceAssignments("job-1", [
    { id: "unit-1", orderId: "job-1", deviceIndex: 1, vehicleId: "veh-1", fleetDeviceId: "dev-1", createdAt: NOW },
  ]);
  const tokens = { resolveAccessToken: (token: string) => ({ id: token, email: `${token}@co.com`, role: "INSTALLER", tenantId: "system" }) };
  const reader = { list: vi.fn(async () => ({ items: [] })) };
  const lookup = {
    forTenant: vi.fn(async () => new Map([["dev-1", { id: "dev-1", imei: "358657106993442", manufacturer: "CNCOTE", model: "TK003" }]])),
  };
  const guides = {
    forModels: vi.fn(async () => [{
      manufacturer: "CNCOTE", model: "TK003", serverPort, smsPasswordSet: false,
      commands: [
        { name: "Server", command: SERVER, purpose: "server_setup", description: null },
        { name: "APN", command: "APN,{apn}#", purpose: "apn", description: null },
      ],
      setupValues: { intervalMovingSeconds: 30, intervalParkedSeconds: 300, heartbeatMinutes: 3, apn: "web.gprs.mtnnigeria.net" },
    }]),
    smsPassword: vi.fn(async () => null),
  };
  const sent: DeviceCommandSend[] = [];
  const sims = new Map<string, string>();
  const log = {
    simNumber: vi.fn(async (id: string) => sims.get(id) ?? null),
    saveSimNumber: vi.fn(async (id: string, sim: string) => void sims.set(id, sim)),
    sendsSince: vi.fn(async (id: string, since: Date) => sent.filter((s) => s.assignmentId === id && s.sentAt >= since).reverse()),
    record: vi.fn(async (s: DeviceCommandSend) => void sent.push(s)),
    settle: vi.fn(async () => undefined),
    forOrder: vi.fn(async () => sent),
    check: vi.fn(async () => null),
    checksForOrder: vi.fn(async () => []),
    startCheck: vi.fn(async () => true),
    saveCheck: vi.fn(async () => undefined),
    claimLiveNotice: vi.fn(async () => true),
  };
  const link = {
    state: vi.fn(async () => ({ configured: true, online: false, gpsFix: null, replies: [] as { text: string; at: Date }[] })),
    send: vi.fn(async () => ({ sent: true, queued: false, reason: null as string | null })),
  };
  const config = { fleet: { telemetryIngestHost: host }, trackerProxy: { directPort: 5023 } };
  const checks = new DeviceCheckUseCases(orders, reader as never, lookup as never, guides as never, log, link, config as never, { execute: vi.fn() } as never);
  const alerts = { raise: vi.fn(async (_alert: Record<string, unknown>) => undefined) };
  const serverAlert = new ServerDetailsAlert(alerts as never);
  const commands = new InstallerDeviceCommandsUseCases(
    tokens as never, installers, orders, guides as never, log, checks, config as never, undefined, undefined, undefined, serverAlert,
  );
  return { commands, link, sent, sims, log, alerts };
}

describe("sending a setup command", () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeEach(async () => { h = await harness(); });

  it("gives an sms: link for the installer's own phone while the device is offline, and remembers the SIM", async () => {
    const result = await h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER, simNumber: "08031234567" }, NOW);

    expect(result).toEqual({ via: "installer_phone", smsLink: "sms:+2348031234567?body=SERVER%2C0%2Ctrack.fleetpro.ng%2C5023%2C0%23" });
    expect(h.link.send).not.toHaveBeenCalled();
    expect(h.sims.get("unit-1")).toBe("+2348031234567");
    expect(h.sent).toMatchObject([{ assignmentId: "unit-1", via: "installer_phone", status: "opened_on_phone", sentBy: "victor" }]);
  });

  it("always goes through the installer's phone, even while the device is online", async () => {
    h.link.state.mockResolvedValue({ configured: true, online: true, gpsFix: null, replies: [] });
    await h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER, simNumber: "08031234567" }, NOW);
    const result = await h.commands.send("user-victor", "job-1", { unit: 1, command: "APN,{apn}#" }, new Date(NOW.getTime() + 10_000));

    expect(result).toEqual({ via: "installer_phone", smsLink: "sms:+2348031234567?body=APN%2Cweb.gprs.mtnnigeria.net%23" });
    expect(h.link.send).not.toHaveBeenCalled();
    expect(h.sent.map((s) => s.status)).toEqual(["opened_on_phone", "opened_on_phone"]);
  });

  it("needs a SIM number when none is known", async () => {
    await expect(h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER }, NOW)).rejects.toThrow("Enter the device's SIM number");
  });

  it("is only for the installer's own job", async () => {
    await expect(h.commands.send("user-bola", "job-1", { unit: 1, command: SERVER, simNumber: "08031234567" }, NOW))
      .rejects.toThrow(InstallationJobNotFoundError);
  });

  it("waits until the installer is on the way or working", async () => {
    const scheduled = await harness({ status: "scheduled" });
    await expect(scheduled.commands.send("user-victor", "job-1", { unit: 1, command: SERVER, simNumber: "08031234567" }, NOW))
      .rejects.toThrow(InstallationJobConflictError);
  });

  it("refuses a command the partner did not save", async () => {
    await expect(h.commands.send("user-victor", "job-1", { unit: 1, command: "FACTORY#", simNumber: "08031234567" }, NOW))
      .rejects.toThrow(DeviceCommandError);
  });

  it("fills Traccar's direct port when the model has none and there is no proxy", async () => {
    const direct = await harness({}, "track.fleetpro.ng", null);
    const result = await direct.commands.send("user-victor", "job-1", { unit: 1, command: SERVER, simNumber: "08031234567" }, NOW);
    expect(result.smsLink).toContain("track.fleetpro.ng%2C5023");
  });

  it("refuses the server setup with 409 while the host is not set, alerts staff once, and still sends other steps", async () => {
    const noHost = await harness({}, "");
    const send = (at: Date) => noHost.commands.send("user-victor", "job-1", { unit: 1, command: SERVER, simNumber: "08031234567" }, at);
    await expect(send(NOW)).rejects.toThrow(InstallationJobConflictError);
    await expect(send(new Date(NOW.getTime() + 10_000))).rejects.toThrow(SERVER_DETAILS_MISSING);
    expect(noHost.alerts.raise).toHaveBeenCalledTimes(1);
    expect(noHost.alerts.raise.mock.calls[0]![0]).toMatchObject({ alertType: "installation_issues", subject: expect.stringContaining("TELEMETRY_INGEST_HOST is not set") });
    expect(noHost.sent).toEqual([]);

    const apn = await noHost.commands.send("user-victor", "job-1", { unit: 1, command: "APN,{apn}#", simNumber: "08031234567" }, NOW);
    expect(apn.smsLink).toContain("APN%2Cweb.gprs.mtnnigeria.net");
  });

  it("spaces sends to one device", async () => {
    await h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER, simNumber: "08031234567" }, NOW);
    await expect(h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER }, new Date(NOW.getTime() + 2000)))
      .rejects.toThrow("Wait a few seconds before sending another command");
  });
});

const SAMPLE = "GPRS,ON;Currently use APN:internet,,;APN Auto set:OFF;SERVER,0,ippublic,5023;URL,http://maps.google.com/maps?q=N6.5,E3.3";

const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
const report = (seconds: number, overrides: Partial<TelemetryReport> = {}): TelemetryReport => ({
  at: at(seconds), fixTime: at(seconds), valid: true, ignition: false, externalPower: true, signal: 4, satellites: 9, iccid: null,
  cells: [{ mcc: 621, mnc: 30 }], ...overrides,
});
const telemetry = (reports: TelemetryReport[]): DeviceTelemetry => ({ configured: true, known: true, online: true, lastUpdate: null, reports });
const EXPECTED = { moving: 30, parked: 300 };

describe("judging a unit from its telemetry", () => {
  const parked = telemetry([report(-600), report(-300), report(-1)]);

  it("passes a unit reporting at its parked interval with a recent fix", () => {
    const facts = telemetryFacts(parked, EXPECTED, NOW);
    expect(facts).toMatchObject({ reporting: true, gpsFix: true, observedIntervalSeconds: 300, externalPower: true, reports: 3 });
    expect(judgeTelemetry(facts, false)).toEqual({ status: "passed", reason: null });
  });

  it("uses the moving interval while the ignition is on", () => {
    const moving = telemetry([report(-180, { ignition: true }), report(-90, { ignition: true }), report(-1, { ignition: true })]);
    const verdict = judgeTelemetry(telemetryFacts(moving, EXPECTED, NOW), false);
    expect(verdict.status).toBe("failed");
    expect(verdict.reason).toContain("every 90s on average but should report at least every 30s while the ignition is on");
    const fast = telemetry([report(-60, { ignition: true }), report(-30, { ignition: true }), report(-1, { ignition: true })]);
    expect(judgeTelemetry(telemetryFacts(fast, EXPECTED, NOW), false).status).toBe("passed");
  });

  it("fails a silent, blocked or fixless unit", () => {
    expect(judgeTelemetry(telemetryFacts(telemetry([]), EXPECTED, NOW), false).reason).toContain("not reporting to FleetPro");
    expect(judgeTelemetry(telemetryFacts(parked, EXPECTED, NOW), true).reason).toBe(CARRIER_BLOCK_MESSAGE);
    const noFix = telemetry([report(-600, { valid: false }), report(-300, { valid: false }), report(-1, { valid: false })]);
    expect(judgeTelemetry(telemetryFacts(noFix, EXPECTED, NOW), false).reason).toContain("No GPS fix");
    const stale = telemetry([report(-3600), report(-3300), report(-3000)]);
    expect(judgeTelemetry(telemetryFacts({ ...stale, online: false }, EXPECTED, NOW), false).status).toBe("failed");
  });

  it("waits for enough reports to judge the interval", () => {
    const two = telemetry([report(-300), report(-1)]);
    expect(judgeTelemetry(telemetryFacts(two, EXPECTED, NOW), false).reason).toContain("2 of 3");
  });

  it("shows the installer the telemetry, and an older check's read-back without values", () => {
    const old = {
      assignmentId: "unit-1", orderId: "job-1", status: "failed" as const, reason: "Wrong server port: device has 5013, expected 5023",
      online: true, gpsFix: true, readBack: { gprsOn: true, apn: "internet", serverMode: 0, host: "ippublic", port: 5013 },
      expected: { host: "ippublic", port: 5023, apn: null },
      mismatches: [{ field: "server port" as const, actual: "5013", expected: "5023" }], corrected: false,
      gprssetReply: SAMPLE, paramReply: null, startedAt: NOW, finishedAt: NOW,
    };
    const view = toInstallerCheckView(old)!;
    expect(view).toMatchObject({ reason: "Server port doesn't match", portMatches: false, mismatches: ["Server port doesn't match"], lastReportAt: null });
    expect(JSON.stringify(view)).not.toMatch(/5013|5023|ippublic/);
    const fresh = toInstallerCheckView({
      ...old, reason: null, status: "passed", readBack: null, expected: null, mismatches: [], gprssetReply: null,
      telemetry: { lastReportAt: NOW.toISOString(), ignition: false, externalPower: true, signal: 4, satellites: 9, reports: 3,
        observedIntervalSeconds: 300, expectedIntervalSeconds: EXPECTED, carrier: "mtn", carrierBlocked: false },
    })!;
    expect(fresh).toMatchObject({ status: "passed", externalPower: true, observedIntervalSeconds: 300, carrier: "mtn", carrierBlocked: false });
  });

  it("needs a recent valid fix", () => {
    expect(hasRecentFix({ valid: true, fixTime: new Date(NOW.getTime() - 60_000) }, NOW)).toBe(true);
    expect(hasRecentFix({ valid: false, fixTime: NOW }, NOW)).toBe(false);
    expect(hasRecentFix({ valid: true, fixTime: new Date(NOW.getTime() - 3_600_000) }, NOW)).toBe(false);
  });
});

describe("setup steps for the installer", () => {
  it("orders the required commands, masks the server and lists the values each step sets", () => {
    const guide = {
      manufacturer: "CNCOTE", model: "TK003", serverPort: 5023, smsPasswordSet: false,
      setupValues: { intervalMovingSeconds: 20, intervalParkedSeconds: 600, heartbeatMinutes: 3, apn: "web.gprs.mtnnigeria.net" },
      commands: [
        { name: "Server", command: SERVER, purpose: "server_setup" as const, description: null },
        { name: "Timer", command: "TIMER,{interval_moving},{interval_parked}#", purpose: "reporting_interval" as const, description: null },
        { name: "Heartbeat", command: "HBT,{heartbeat_minutes}#", purpose: "heartbeat" as const, description: null },
        { name: "Restart", command: "RESET#", purpose: "restart" as const, description: null },
      ],
    };
    const steps = setupSteps(guide as never, { host: "track.fleetpro.ng", port: 5023 }, { ...SYSTEM, interval_moving: "20", interval_parked: "600", heartbeat_minutes: "3", apn: "web" });
    expect(steps.map((s) => s.purpose)).toEqual(["heartbeat", "reporting_interval", "server_setup"]);
    expect(steps[1]!.values).toEqual([
      { key: "interval_moving", label: "Reporting interval while moving", unit: "seconds", value: 20 },
      { key: "interval_parked", label: "Reporting interval while parked", unit: "seconds", value: 600 },
    ]);
    expect(steps[2]!.values).toEqual([]);
    expect(steps[1]!.inputs).toEqual([]);
    expect(JSON.stringify(steps)).not.toMatch(/track\.fleetpro\.ng|5023/);
    expect(steps.every((s) => s.blocked === undefined)).toBe(true);

    const noHost = setupSteps(guide as never, { host: null, port: 5023 }, { ...SYSTEM, server_address: null, heartbeat_minutes: "3" });
    expect(noHost.find((s) => s.purpose === "server_setup")).toMatchObject({ blocked: "FleetPro has not set the server details yet. Contact support.", inputs: [] });
    expect(noHost.filter((s) => s.purpose !== "server_setup").every((s) => s.blocked === undefined)).toBe(true);
  });
});

describe("the sms: link", () => {
  it("opens Messages with the number and command", () => {
    expect(smsUri("+2348031234567", "APN,web#")).toBe("sms:+2348031234567?body=APN%2Cweb%23");
  });
});
