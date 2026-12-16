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
} from "@auth/installation/domain/device-command";
import { DeviceCommandSendFailedError, settleReplies, toSendView, withInputs } from "@auth/installation/application/use-cases/installer-device-commands.use-cases";
import { DeviceCheckUseCases, toInstallerCheckView } from "@auth/installation/application/use-cases/device-check.use-cases";
import {
  chooseTransport,
  compareSettings,
  expectedApn,
  hasRecentFix,
  judge,
  matchReply,
  parseGprsSettings,
  QUEUED_NOTE,
  serverCommand,
  smsUri,
} from "@auth/installation/domain/device-check";

const NOW = new Date("2026-12-15T21:00:00Z");
const SYSTEM = { server_address: "track.fleetpro.ng", server_port: "5023", imei: "358657106993442", password: null };
const SERVER = "SERVER,0,{server_address},{server_port},0#";

describe("filling a device command", () => {
  it("fills system values and asks for the rest", () => {
    expect(fillCommand(SERVER, SYSTEM)).toBe("SERVER,0,track.fleetpro.ng,5023,0#");
    expect(inputsFor("APN,{apn},{imei}#", SYSTEM)).toEqual(["apn"]);
    expect(fillCommand("APN,{apn}#", SYSTEM, { apn: " web.gprs.mtnnigeria.net " })).toBe("APN,web.gprs.mtnnigeria.net#");
  });

  it("asks for a system value this deployment does not have", () => {
    const noHost = { ...SYSTEM, server_address: null };
    expect(inputsFor(SERVER, noHost)).toEqual(["server_address"]);
    expect(() => fillCommand(SERVER, noHost)).toThrow("Enter a value for server address");
    expect(fillCommand(SERVER, noHost, { server_address: "1.2.3.4" })).toBe("SERVER,0,1.2.3.4,5023,0#");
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
    expect(withInputs([guide] as never, "track.fleetpro.ng")[0]!.commands[0]!.inputs).toEqual(["server_port"]);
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
    expect(toSendView({ ...base, command: "GPRSSET#", reply: SAMPLE }, endpoint)).toMatchObject({ command: "GPRSSET#", reply: "Reply received", replyHidden: true });
  });
});

function installer(id: string, partnerId: string | null = "partner-1"): StoredInstaller {
  return {
    id, userId: `user-${id}`, partnerId, code: `INS-${id}`, firstName: id, lastName: "Installer", fullName: `${id} Installer`,
    email: `${id}@fieldops.ng`, phoneNumber: "+2348031234567", team: "", state: "Lagos", city: "Ikeja", serviceAreas: ["Lagos"],
    capabilities: ["device_installation"], photoKey: null, notificationPreferences: null, displayPreferences: null,
    workPreferences: null, status: "active", maxActiveJobs: 3, lastActivityAt: null, createdAt: NOW, updatedAt: NOW,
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

async function harness(orderOverrides: Partial<StoredInstallationOrder> = {}) {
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
      manufacturer: "CNCOTE", model: "TK003", serverPort: 5023, smsPasswordSet: false,
      commands: [{ name: "Server", command: SERVER, description: null }, { name: "APN", command: "APN,{apn}#", description: null }],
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
  const config = { fleet: { telemetryIngestHost: "track.fleetpro.ng" } };
  const checks = new DeviceCheckUseCases(orders, reader as never, lookup as never, guides as never, log, link, config as never, { execute: vi.fn() } as never);
  const commands = new InstallerDeviceCommandsUseCases(tokens as never, installers, orders, guides as never, log, link, checks, config as never);
  return { commands, link, sent, sims, log };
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

  it("sends over GPRS once the device is online and waits for its reply", async () => {
    h.link.state.mockResolvedValue({ configured: true, online: true, gpsFix: null, replies: [] });
    const result = await h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER }, NOW);

    expect(result).toEqual({ via: "gprs", smsLink: null });
    expect(h.link.send).toHaveBeenCalledWith("358657106993442", "SERVER,0,track.fleetpro.ng,5023,0#");
    expect(h.sent).toMatchObject([{ via: "gprs", status: "awaiting_reply" }]);
    await expect(h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER }, new Date(NOW.getTime() + 10_000)))
      .rejects.toThrow("Wait for the device to answer the last command");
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

  it("spaces sends to one device", async () => {
    await h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER, simNumber: "08031234567" }, NOW);
    await expect(h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER }, new Date(NOW.getTime() + 2000)))
      .rejects.toThrow("Wait a few seconds before sending another command");
  });

  it("records a GPRS send the tracking server refused", async () => {
    h.link.state.mockResolvedValue({ configured: true, online: true, gpsFix: null, replies: [] });
    h.link.send.mockResolvedValueOnce({ sent: false, queued: false, reason: "The device is offline" });
    await expect(h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER }, NOW)).rejects.toThrow(DeviceCommandSendFailedError);
    expect(h.sent).toMatchObject([{ via: "gprs", status: "failed", error: "The device is offline" }]);
  });

  it("waits longer for a command the tracking server queued until the device next reports", async () => {
    h.link.state.mockResolvedValue({ configured: true, online: true, gpsFix: null, replies: [] });
    h.link.send.mockResolvedValueOnce({ sent: true, queued: true, reason: null });
    await h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER }, NOW);

    expect(h.sent).toMatchObject([{ via: "gprs", status: "awaiting_reply", error: QUEUED_NOTE }]);
    await expect(h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER }, new Date(NOW.getTime() + 2 * 60_000)))
      .rejects.toThrow("Wait for the device to answer the last command");
  });
});

const SAMPLE = "GPRS,ON;Currently use APN:internet,,;APN Auto set:OFF;SERVER,0,ippublic,5023;URL,http://maps.google.com/maps?q=N6.5,E3.3";

describe("reading a tracker's settings back", () => {
  it("parses the GPRSSET# reply", () => {
    expect(parseGprsSettings(SAMPLE)).toEqual({ gprsOn: true, apn: "internet", serverMode: 0, host: "ippublic", port: 5023 });
    expect(parseGprsSettings("gprs,off;")).toEqual({ gprsOn: false, apn: null, serverMode: null, host: null, port: null });
  });

  it("names each setting that differs from what we expect", () => {
    const actual = parseGprsSettings(SAMPLE);
    expect(compareSettings(actual, { host: "ippublic", port: 5023, apn: "internet" })).toEqual([]);
    expect(compareSettings(actual, { host: "track.fleetpro.ng", port: 5023, apn: "web.gprs.mtnnigeria.net" })).toEqual([
      { field: "server host", actual: "ippublic", expected: "track.fleetpro.ng" },
      { field: "apn", actual: "internet", expected: "web.gprs.mtnnigeria.net" },
    ]);
    expect(compareSettings(actual, { host: null, port: null, apn: null })).toEqual([]);
  });

  it("takes the expected APN from a literal saved command only", () => {
    expect(expectedApn([{ command: "APN,internet#" }])).toBe("internet");
    expect(expectedApn([{ command: "APN,{apn}#" }])).toBeNull();
    expect(serverCommand("1.2.3.4", 5023)).toBe("SERVER,0,1.2.3.4,5023,0#");
    expect(serverCommand("track.fleetpro.ng", 5023)).toBe("SERVER,1,track.fleetpro.ng,5023,0#");
  });
});

describe("matching replies to commands", () => {
  const sentAt = new Date("2026-12-15T21:00:00Z");
  const at = (s: number) => new Date(sentAt.getTime() + s * 1000);

  it("takes the first reply inside the window", () => {
    expect(matchReply(sentAt, [{ text: "old", at: at(-30) }, { text: "ok", at: at(4) }, { text: "later", at: at(9) }])?.text).toBe("ok");
    expect(matchReply(sentAt, [{ text: "late", at: at(61) }])).toBeNull();
  });

  it("settles a waiting command with its reply, or no reply once the window closes", async () => {
    const base = { orderId: "job-1", assignmentId: "unit-1", via: "gprs" as const, status: "awaiting_reply" as const, reply: null, replyAt: null, error: null, sentBy: null };
    const sends: DeviceCommandSend[] = [{ ...base, id: "a", command: "GPRSSET#", sentAt }, { ...base, id: "b", command: "PARAM#", sentAt: at(-120) }];
    const log = { settle: vi.fn(async () => undefined) };
    const link = { state: vi.fn(async () => ({ configured: true, online: true, gpsFix: null, replies: [{ text: SAMPLE, at: at(3) }] })), send: vi.fn() };
    await settleReplies(log as never, link, sends, () => "358657106993442", at(30));
    expect(log.settle).toHaveBeenCalledWith("a", "replied", SAMPLE, at(3));
    expect(log.settle).toHaveBeenCalledWith("b", "no_reply", null, null);
  });

  it("matches a queued command's reply that came with the device's next report", async () => {
    const send: DeviceCommandSend = {
      id: "q", orderId: "job-1", assignmentId: "unit-1", via: "gprs", status: "awaiting_reply", reply: null, replyAt: null,
      error: QUEUED_NOTE, sentBy: null, command: "GPRSSET#", sentAt,
    };
    const log = { settle: vi.fn(async () => undefined) };
    const link = { state: vi.fn(async () => ({ configured: true, online: true, gpsFix: null, replies: [{ text: SAMPLE, at: at(170) }] })), send: vi.fn() };
    await settleReplies(log as never, link, [send], () => "358657106993442", at(180));
    expect(log.settle).toHaveBeenCalledWith("q", "replied", SAMPLE, at(170));
  });
});

describe("judging a unit", () => {
  const ok = { online: true, readBack: parseGprsSettings(SAMPLE), mismatches: [], expectedKnown: true, gpsFix: true };

  it("passes only with telemetry, matching settings and a GPS fix", () => {
    expect(judge(ok)).toEqual({ status: "passed", reason: null });
    expect(judge({ ...ok, online: false }).reason).toBe("The device is not connected to the tracking server");
    expect(judge({ ...ok, readBack: null }).reason).toBe("The device did not answer the settings check");
    expect(judge({ ...ok, mismatches: [{ field: "server port", actual: "5013", expected: "5023" }] }).reason)
      .toBe("Server port doesn't match");
    expect(judge({ ...ok, gpsFix: false }).status).toBe("failed");
  });

  it("tells the installer what matches without the values", () => {
    const check = {
      assignmentId: "unit-1", orderId: "job-1", status: "failed" as const, reason: "Wrong server port: device has 5013, expected 5023",
      online: true, gpsFix: true, readBack: { ...parseGprsSettings(SAMPLE), port: 5013 }, expected: { host: "ippublic", port: 5023, apn: null },
      mismatches: [{ field: "server port" as const, actual: "5013", expected: "5023" }], corrected: false,
      gprssetReply: SAMPLE, paramReply: null, startedAt: NOW, finishedAt: NOW,
    };
    const view = toInstallerCheckView(check)!;
    expect(view).toMatchObject({ reason: "Server port doesn't match", serverMatches: true, portMatches: false, apnMatches: null, mismatches: ["Server port doesn't match"] });
    expect(JSON.stringify(view)).not.toMatch(/5013|5023|ippublic/);
  });

  it("falls back to telemetry and GPS when nothing is expected", () => {
    expect(judge({ ...ok, readBack: null, expectedKnown: false })).toEqual({ status: "passed", reason: null });
  });

  it("needs a recent valid fix", () => {
    const now = new Date("2026-12-15T21:00:00Z");
    expect(hasRecentFix({ valid: true, fixTime: new Date(now.getTime() - 60_000) }, now)).toBe(true);
    expect(hasRecentFix({ valid: false, fixTime: now }, now)).toBe(false);
    expect(hasRecentFix({ valid: true, fixTime: new Date(now.getTime() - 3_600_000) }, now)).toBe(false);
  });
});

describe("choosing how a command travels", () => {
  it("uses GPRS only when the tracking server sees the device online", () => {
    expect(chooseTransport({ configured: true, online: true })).toBe("gprs");
    expect(chooseTransport({ configured: true, online: false })).toBe("installer_phone");
    expect(chooseTransport({ configured: false, online: true })).toBe("installer_phone");
    expect(chooseTransport(null)).toBe("installer_phone");
    expect(smsUri("+2348031234567", "APN,web#")).toBe("sms:+2348031234567?body=APN%2Cweb%23");
  });
});
