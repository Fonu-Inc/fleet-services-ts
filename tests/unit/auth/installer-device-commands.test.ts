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
import { DeviceCommandSendFailedError, withInputs } from "@auth/installation/application/use-cases/installer-device-commands.use-cases";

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
    const guide = { manufacturer: "CNCOTE", model: "TK003", serverPort: null, smsPasswordSet: true, commands: [{ name: "Server", command: SERVER, description: null }] };
    expect(withInputs([guide] as never, "track.fleetpro.ng")[0]!.commands[0]!.inputs).toEqual(["server_port"]);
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
    forOrder: vi.fn(async () => sent),
  };
  const sms = { send: vi.fn(async () => ({ messageId: "msg-1", providerMessageId: "dotgo-1", status: "sent" })) };
  const config = { fleet: { telemetryIngestHost: "track.fleetpro.ng" } };
  const commands = new InstallerDeviceCommandsUseCases(
    tokens as never, installers, orders, reader as never, lookup as never, guides as never, log, sms, config as never,
  );
  return { commands, sms, sent, sims, log };
}

describe("sending a setup command", () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeEach(async () => { h = await harness(); });

  it("sends the filled command to the SIM the installer gives and remembers it", async () => {
    await h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER, simNumber: "08031234567" }, NOW);

    expect(h.sms.send).toHaveBeenCalledWith("+2348031234567", "SERVER,0,track.fleetpro.ng,5023,0#");
    expect(h.sims.get("unit-1")).toBe("+2348031234567");
    expect(h.sent).toMatchObject([{ assignmentId: "unit-1", status: "sent", messageId: "msg-1", sentBy: "victor" }]);
  });

  it("needs a SIM number when none is known", async () => {
    await expect(h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER }, NOW)).rejects.toThrow("Enter the device's SIM number");
    expect(h.sms.send).not.toHaveBeenCalled();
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
    expect(h.sms.send).not.toHaveBeenCalled();
  });

  it("spaces sends to one device", async () => {
    await h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER, simNumber: "08031234567" }, NOW);
    await expect(h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER }, new Date(NOW.getTime() + 2000)))
      .rejects.toThrow("Wait a few seconds before sending another command");
  });

  it("records a failed send", async () => {
    h.sms.send.mockRejectedValueOnce(new Error("notification_send_503:sms provider down"));
    await expect(h.commands.send("user-victor", "job-1", { unit: 1, command: SERVER, simNumber: "08031234567" }, NOW))
      .rejects.toThrow(DeviceCommandSendFailedError);
    expect(h.sent).toMatchObject([{ status: "failed", error: "notification_send_503:sms provider down" }]);
  });
});
