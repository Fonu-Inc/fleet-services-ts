import { describe, expect, it, vi } from "vitest";

const execute = vi.fn();
vi.mock("../../../apps/auth/src/contexts/auth/session/infrastructure/persistence/auth-orm", () => ({
  getAuthOrm: async () => ({ em: { getConnection: () => ({ execute }) } }),
}));
import { InMemoryInstallationOrderRepository } from "@auth/installation";
import type { StoredInstallationOrder } from "@auth/installation/domain/installation-order.repository";
import type { NoticeOutcome, UnitFacts, UnitNotice, UnitNoticeKind } from "@auth/installation/domain/ports/device-command-log.port";
import { SqlDeviceCommandLog } from "@auth/installation/infrastructure/device-commands/sql-device-command-log";
import { fillCommand, inputsFor } from "@auth/installation/domain/device-command";
import { NotifyCustomerDeviceLiveUseCase } from "@auth/installation/application/use-cases/notify-customer-device-live.use-case";
import { ModelSetupValuesService, SetupValueError } from "@auth/installation/application/services/model-setup-values.service";
import { SqlModelSetupValuesStore } from "@auth/installation/infrastructure/device-guides/sql-model-setup-values.store";
import { ChecklistAutoTicker } from "@auth/installation/application/services/checklist-auto-ticker.service";
import { FleetDeviceLink, toTelemetry } from "@auth/installation/infrastructure/device-commands/fleet-device.link";
import { autoTicks, checklistItem } from "@auth/installation/domain/installation-checklist";
import { carrierOf } from "@auth/installation/domain/device-telemetry";
import { platformValues, stepValues } from "@auth/installation/domain/platform-values";
import { COMMAND_PURPOSES, inferPurpose, isLocationCommand, missingRequiredPurposes, purposeOf, redactPosition } from "@shared/devices";

const NOW = new Date("2026-12-16T10:00:00Z");
const RANGES = {
  interval_moving: { recommended: 30, min: 10, max: 60, unit: "seconds" as const },
  interval_parked: { recommended: 300, min: 60, max: 3600, unit: "seconds" as const },
  heartbeat_minutes: { recommended: 3, min: 1, max: 10, unit: "minutes" as const },
};
const config = { persistence: { backend: "in-memory" }, trackerSetup: { ranges: RANGES, apn: "web.gprs.mtnnigeria.net" } };

describe("command purposes", () => {
  it("infers a purpose from older commands", () => {
    expect(inferPurpose("SERVER,1,{server_address},{server_port},0#")).toBe("server_setup");
    expect(inferPurpose("timer,30,300#")).toBe("reporting_interval");
    expect(inferPurpose("HBT,3#")).toBe("heartbeat");
    expect(inferPurpose("APN,web#")).toBe("apn");
    expect(inferPurpose("GPRSSET#")).toBe("settings_read");
    expect(inferPurpose("WHERE#")).toBe("other");
    expect(inferPurpose("RELAY,1#")).toBe("engine_cut");
    expect(inferPurpose("RELAY,0#")).toBe("engine_restore");
    expect(inferPurpose("RESET#")).toBe("other");
    expect(purposeOf({ command: "RESET#", purpose: "restart" })).toBe("restart");
  });

  it("has no location purpose and knows the location commands", () => {
    expect(COMMAND_PURPOSES).not.toContain("location");
    for (const c of ["WHERE#", " where , 1 #", "URL#", "POSITION#"]) expect(isLocationCommand(c)).toBe(true);
    for (const c of ["PARAM#", "STATUS#", "RESET#"]) expect(isLocationCommand(c)).toBe(false);
  });

  it("names the required purposes still missing", () => {
    expect(missingRequiredPurposes([{ command: "SERVER,1#", purpose: "server_setup" }])).toEqual(["reporting_interval", "heartbeat", "apn"]);
    expect(missingRequiredPurposes([{ command: "SERVER#" }, { command: "TIMER#" }, { command: "HBT#" }])).toEqual(["apn"]);
    expect(missingRequiredPurposes([{ command: "SERVER#" }, { command: "TIMER#" }, { command: "HBT#" }, { command: "APN,web.gprs.mtnnigeria.net#" }])).toEqual([]);
  });
});

describe("platform values", () => {
  const service = () => new ModelSetupValuesService(config as never, new SqlModelSetupValuesStore(config as never));

  it("lists each value with its recommendation and range", () => {
    const values = platformValues(RANGES, "web.gprs.mtnnigeria.net");
    expect(values).toEqual([
      { key: "interval_moving", label: "Reporting interval while moving", unit: "seconds", value: 30, recommended: 30, min: 10, max: 60, overridden: false },
      { key: "interval_parked", label: "Reporting interval while parked", unit: "seconds", value: 300, recommended: 300, min: 60, max: 3600, overridden: false },
      { key: "heartbeat_minutes", label: "Heartbeat", unit: "minutes", value: 3, recommended: 3, min: 1, max: 10, overridden: false },
      { key: "apn", label: "APN", unit: null, value: "web.gprs.mtnnigeria.net", recommended: "web.gprs.mtnnigeria.net", min: null, max: null, overridden: false },
    ]);
  });

  it("saves overrides within range and resets one with null", async () => {
    const s = service();
    const updated = await s.update("cat-1", { interval_moving: 20, heartbeat_minutes: "5" });
    expect(updated.platformValues.find((v) => v.key === "interval_moving")).toMatchObject({ value: 20, overridden: true });
    expect(updated.platformValues.find((v) => v.key === "heartbeat_minutes")).toMatchObject({ value: 5, overridden: true });
    const reset = await s.update("cat-1", { interval_moving: null });
    expect(reset.platformValues.find((v) => v.key === "interval_moving")).toMatchObject({ value: 30, overridden: false });
  });

  it("refuses a value outside its range with the advice", async () => {
    const s = service();
    await expect(s.update("cat-1", { interval_moving: 5 })).rejects.toThrow("Use between 10 and 60 seconds; we recommend 30");
    await expect(s.update("cat-1", { interval_parked: 4000 })).rejects.toThrow("Use between 60 and 3600 seconds; we recommend 300");
    await expect(s.update("cat-1", { heartbeat_minutes: 2.5 })).rejects.toThrow("Use between 1 and 10 minutes; we recommend 3");
    await expect(s.update("cat-1", { apn: "bad apn#" })).rejects.toThrow(SetupValueError);
    await expect(s.update("cat-1", { server_port: 5023 })).rejects.toThrow("Unknown setting");
  });

  it("tells a step which values it sets, never server, port or password", () => {
    const values = { intervalMovingSeconds: 30, intervalParkedSeconds: 300, heartbeatMinutes: 3, apn: "web.gprs.mtnnigeria.net" };
    expect(stepValues("HBT,{heartbeat_minutes},{password}#", values)).toEqual([{ key: "heartbeat_minutes", label: "Heartbeat", unit: "minutes", value: 3 }]);
    expect(stepValues("SERVER,1,{server_address},{server_port},0#", values)).toEqual([]);
    expect(stepValues("APN,{apn}#", values)).toEqual([{ key: "apn", label: "APN", unit: null, value: "web.gprs.mtnnigeria.net" }]);
  });
});

describe("the fleet device link and location", () => {
  function link(replies: { text: string; at: string }[] = []) {
    const fleet = {
      traccarCommand: vi.fn(async () => ({ sent: true, queued: false })),
      traccarState: vi.fn(async () => ({ configured: true, online: true, gpsFix: null, replies })),
    };
    return { link: new FleetDeviceLink(fleet as never), fleet };
  }

  it("refuses a location command without calling fleet", async () => {
    const h = link();
    for (const command of ["WHERE#", " where# ", "URL#", "POSITION#"]) {
      expect(await h.link.send("358657106990000", command)).toEqual({ sent: false, reason: "Commands that report the tracker's location are not allowed" });
    }
    expect(h.fleet.traccarCommand).not.toHaveBeenCalled();
    expect((await h.link.send("358657106990000", "PARAM#")).sent).toBe(true);
  });

  it("removes any reply that carries a position", async () => {
    const at = "2026-12-16T10:00:00.000Z";
    const h = link([
      { text: "Current position! Lat:N6.607782,Lon:E3.354683,Course:0.00,Speed:0.00", at },
      { text: "N6.607782,E3.354683", at },
      { text: "http://maps.google.com/maps?q=N6.607782,E3.354683", at },
      { text: "APN:web.gprs.mtnnigeria.net", at },
    ]);
    const state = await h.link.state("358657106990000");
    expect(state!.replies.map((r) => r.text)).toEqual(["Location removed", "Location removed", "Location removed", "APN:web.gprs.mtnnigeria.net"]);
    expect(redactPosition("lat = 6.6")).toBe("Location removed");
  });
});

describe("reading telemetry from fleet", () => {
  it("takes power, ignition, signal and the serving cell from Traccar's positions", () => {
    const t = toTelemetry({
      configured: true, known: true, online: true, lastUpdate: "2026-12-16T09:59:00Z",
      positions: [
        { serverTime: "2026-12-16T09:59:00Z", fixTime: "2026-12-16T09:58:59Z", valid: true,
          attributes: { charge: true, ignition: false, rssi: 4, sat: 9, iccid: "89234010000000000000" },
          network: { radioType: "gsm", cellTowers: [{ mobileCountryCode: 621, mobileNetworkCode: 30, cellId: 1, locationAreaCode: 2 }] } },
        { serverTime: "2026-12-16T09:54:00Z", fixTime: null, valid: false, attributes: { power: 0 }, network: null },
      ],
    });
    expect(t.reports.map((r) => r.at.toISOString())).toEqual(["2026-12-16T09:54:00.000Z", "2026-12-16T09:59:00.000Z"]);
    expect(t.reports[0]).toMatchObject({ externalPower: false, cells: [] });
    expect(t.reports[1]).toMatchObject({ externalPower: true, ignition: false, signal: 4, satellites: 9, cells: [{ mcc: 621, mnc: 30 }] });
    expect(carrierOf(t, { allowedMcc: "621", allowedMncs: ["30"] })).toEqual({ carrier: "mtn", detail: "MCC 621 MNC 30" });
  });

  it("ignores empty cells (MCC or MNC 0) and trims the allowed codes", () => {
    const report = (cells: { mcc: number; mnc: number }[]) => ({
      at: NOW, fixTime: NOW, valid: true, ignition: null, externalPower: null, signal: null, satellites: null, iccid: null, cells,
    });
    const rules = { allowedMcc: " 621 ", allowedMncs: [" 30"] };
    const t = (reports: ReturnType<typeof report>[]) => ({ configured: true, known: true, online: true, lastUpdate: NOW, reports });
    expect(carrierOf(t([report([{ mcc: 0, mnc: 0 }])]), rules)).toEqual({ carrier: "unknown", detail: null });
    expect(carrierOf(t([report([{ mcc: 621, mnc: 30 }]), report([{ mcc: 621, mnc: 0 }])]), rules)).toEqual({ carrier: "mtn", detail: "MCC 621 MNC 30" });
  });
});

describe("the system-owned checklist items", () => {
  it("ticks communication when every unit is verified and none blocked, power from the data", () => {
    expect(autoTicks([{ verified: true, blocked: false, externalPower: true }])).toEqual({
      verify_device_communication: true, confirm_device_communicating: true, verify_device_power: true,
    });
    expect(autoTicks([{ verified: true, blocked: true, externalPower: true }]).verify_device_communication).toBe(false);
    expect(autoTicks([{ verified: true, blocked: false, externalPower: false }]).verify_device_power).toBe(false);
    expect(autoTicks([{ verified: false, blocked: false, externalPower: null }]).verify_device_power).toBe(false);
    expect(checklistItem("verify_device_power")?.auto).toBe(true);
    expect(checklistItem("install_device")?.auto).toBeUndefined();
  });

  it("saves and removes the ticks as the system", async () => {
    const orders = new InMemoryInstallationOrderRepository();
    const order = { id: "job-1", orderNumber: "FL-1", tenantId: "t1", status: "in_progress" } as unknown as StoredInstallationOrder;
    await orders.save({ ...order, scheduledDate: NOW, createdAt: NOW, updatedAt: NOW } as never);
    await orders.replaceAssignments("job-1", [{ id: "unit-1", orderId: "job-1", deviceIndex: 1, vehicleId: "veh-1", fleetDeviceId: "dev-1", createdAt: NOW }]);
    let status = "verified";
    const devices = { forTenant: vi.fn(async () => new Map([["dev-1", { id: "dev-1", imei: "358657106993442", verificationStatus: status }]])) };
    const ticker = new ChecklistAutoTicker(orders, devices as never, { check: vi.fn(async () => null) } as never);

    await ticker.sync(order, new Map([["dev-1", { externalPower: true, at: NOW }]]), NOW);
    const ticks = await orders.findTicks("job-1");
    expect(ticks.map((t) => t.itemKey).sort()).toEqual(["confirm_device_communicating", "verify_device_communication", "verify_device_power"]);
    expect(ticks.every((t) => t.checkedBy === "system")).toBe(true);

    status = "pending";
    await ticker.sync(order, new Map([["dev-1", { externalPower: false, at: NOW }]]), NOW);
    expect(await orders.findTicks("job-1")).toEqual([]);
  });

  it("judges power on each unit's own stored reading, so one unit's reading does not untick another", async () => {
    const orders = new InMemoryInstallationOrderRepository();
    const order = { id: "job-1", orderNumber: "FL-1", tenantId: "t1", status: "in_progress" } as unknown as StoredInstallationOrder;
    await orders.save({ ...order, scheduledDate: NOW, createdAt: NOW, updatedAt: NOW } as never);
    await orders.replaceAssignments("job-1", [
      { id: "unit-1", orderId: "job-1", deviceIndex: 1, vehicleId: "veh-1", fleetDeviceId: "dev-1", createdAt: NOW },
      { id: "unit-2", orderId: "job-1", deviceIndex: 2, vehicleId: "veh-2", fleetDeviceId: "dev-2", createdAt: NOW },
    ]);
    const devices = { forTenant: vi.fn(async () => new Map(["dev-1", "dev-2"].map((id) => [id, { id, imei: null, verificationStatus: "verified" }]))) };
    const facts = new Map<string, UnitFacts>();
    const log = {
      check: vi.fn(async () => ({ telemetry: { externalPower: false } })),
      saveUnitFacts: vi.fn(async (id: string, _order: string, f: UnitFacts) => {
        const old = facts.get(id);
        if (!old?.at || !f.at || old.at <= f.at) facts.set(id, f);
      }),
      unitFacts: vi.fn(async () => new Map(facts)),
    };
    const ticker = new ChecklistAutoTicker(orders, devices as never, log as never);
    const power = async () => (await orders.findTicks("job-1")).some((t) => t.itemKey === "verify_device_power");

    await ticker.sync(order, new Map([["dev-1", { externalPower: true, at: NOW }]]), NOW);
    expect(await power()).toBe(false);
    await ticker.sync(order, new Map([["dev-2", { externalPower: true, at: NOW }]]), NOW);
    expect(await power()).toBe(true);
    await ticker.sync(order, new Map([["dev-2", { externalPower: true, at: new Date(NOW.getTime() + 60_000) }]]), NOW);
    expect(await power()).toBe(true);
    await ticker.sync(order, new Map([["dev-1", { externalPower: false, at: new Date(NOW.getTime() - 60_000) }]]), NOW);
    expect(await power()).toBe(true);
  });
});

describe("customer notices per unit", () => {
  const VEHICLE = { id: "veh-1", registrationNumber: "LSD-123-AB", vehicleType: "truck", make: "Toyota", model: "Hilux", year: 2020, chassisNumber: null, color: null };

  async function harness(status: StoredInstallationOrder["status"], send: (n: { channel: string }) => Promise<void> = async () => undefined) {
    const orders = new InMemoryInstallationOrderRepository();
    const stored = {
      id: "job-1", orderNumber: "FL-1012", reminderSentAt: null, applicationId: null, tenantId: "tenant-1",
      stockInstallation: { requestId: "r", customerName: "Ada", customerEmail: "ada@co.com", vehicles: [VEHICLE] },
      scheduledDate: NOW, timeSlot: "afternoon", addressLine: "x", city: "Ikeja", state: "Lagos", siteContactName: "Ada",
      siteContactPhone: "+2347014452219", notes: null, installerNotes: null, installerId: "victor", status, preExceptionStatus: null,
      assignedAt: NOW, acceptedAt: NOW, startedAt: NOW, issueReportedAt: null, completedAt: status === "completed" ? NOW : null,
      cancelledAt: null, createdAt: NOW, updatedAt: NOW,
    } as StoredInstallationOrder;
    await orders.save(stored);
    await orders.replaceAssignments("job-1", [{ id: "unit-1", orderId: "job-1", deviceIndex: 1, vehicleId: "veh-1", fleetDeviceId: "dev-1", createdAt: NOW }]);
    const notices = new Map<string, UnitNotice>();
    const log = {
      check: vi.fn(async () => ({ status: "passed" })),
      claimLiveNotice: vi.fn(async () => true),
      claimNotice: vi.fn(async (assignmentId: string, orderId: string, kind: UnitNoticeKind) => {
        const n = notices.get(`${assignmentId}:${kind}`);
        if (n && n.status !== "failed") return null;
        notices.set(`${assignmentId}:${kind}`, {
          assignmentId, orderId, kind, status: "sending", attempts: (n?.attempts ?? 0) + 1, error: null, channels: n?.channels ?? {}, sentAt: null, updatedAt: NOW,
        });
        return { sentChannels: Object.keys(n?.channels ?? {}).filter((c) => n!.channels[c] === "sent") };
      }),
      settleNotice: vi.fn(async (assignmentId: string, kind: UnitNoticeKind, outcome: NoticeOutcome) => {
        const n = notices.get(`${assignmentId}:${kind}`)!;
        notices.set(`${assignmentId}:${kind}`, {
          ...n, status: outcome.sent ? "sent" : "failed", error: outcome.error ?? null, channels: { ...n.channels, ...outcome.channels },
        });
      }),
      ordersMissingLiveNotice: vi.fn(async () => [...notices.values()].some((n) => n.kind === "live" && n.status === "sent") ? [] : ["job-1"]),
    };
    const devices = {
      forTenant: vi.fn(async () => new Map([["dev-1", {
        id: "dev-1", imei: "358657106993442", manufacturer: "CNCOTE", model: "TK003", verificationStatus: "verified", lastSeen: null, vehicleId: "fleet-veh-9",
      }]])),
    };
    const publisher = { notify: vi.fn(send) };
    const bus = { publish: vi.fn(async () => undefined) };
    const live = new NotifyCustomerDeviceLiveUseCase(
      orders, { findById: vi.fn(), findVehiclesByApplicationId: vi.fn() } as never, devices as never, { handOver: vi.fn() } as never,
      publisher as never, bus as never, { app: { tenantAppUrl: "https://app.fleetpro.ng" } } as never, log as never,
    );
    return { live, stored, publisher, notices, bus };
  }

  it("tells the customer once that the tracker is communicating with FleetPro", async () => {
    const h = await harness("in_progress");
    expect(await h.live.communicating("dev-1", NOW)).toBe(true);
    expect(await h.live.communicating("dev-1", NOW)).toBe(false);
    expect(h.publisher.notify).toHaveBeenCalledTimes(1);
    expect(h.publisher.notify).toHaveBeenCalledWith(expect.objectContaining({ channel: "email", notificationType: "device_communicating" }));
    expect(h.bus.publish).toHaveBeenCalledWith("tm.tenant-1.device.communicating", expect.objectContaining({
      type: "device.communicating", data: { device_id: "dev-1", plate: "LSD-123-AB", order_number: h.stored.orderNumber },
    }));
    const email = (h.publisher.notify.mock.calls as unknown as [{ channel: string; content: string }][]).find(([n]) => n.channel === "email")![0];
    expect(email.content.split("\n")[0]).toBe("Your tracker on LSD-123-AB is now communicating with FleetPro");
  });

  it("records a failed live notice and sends it on the retry sweep", async () => {
    let fail = true;
    const h = await harness("completed", async () => { if (fail) throw new Error("notification service down"); });
    await h.live.forOrder(h.stored, NOW);
    expect(h.notices.get("unit-1:live")).toMatchObject({ status: "failed", attempts: 1, channels: { email: "failed", in_app: "sent" } });
    expect(h.notices.get("unit-1:live")?.error).toContain("notification service down");

    fail = false;
    expect(await h.live.retryMissing(NOW)).toBe(1);
    expect(h.notices.get("unit-1:live")).toMatchObject({ status: "sent", attempts: 2 });
    expect(await h.live.retryMissing(NOW)).toBe(0);
    expect(h.bus.publish).toHaveBeenCalledTimes(1);
  });

  it("re-sends only the channel that failed", async () => {
    let emailDown = true;
    const h = await harness("completed", async (n) => { if (n.channel === "email" && emailDown) throw new Error("smtp down"); });
    await h.live.forOrder(h.stored, NOW);
    expect(h.notices.get("unit-1:live")).toMatchObject({ status: "failed", channels: { email: "failed", in_app: "sent" } });

    emailDown = false;
    await h.live.retryMissing(NOW);
    expect(h.publisher.notify).toHaveBeenCalledTimes(2);
    expect(h.bus.publish).toHaveBeenCalledTimes(1);
    expect(h.notices.get("unit-1:live")).toMatchObject({ status: "sent", channels: { email: "sent", in_app: "sent" } });
  });

  it("only retries units linked to a vehicle, oldest completion first", async () => {
    execute.mockReset();
    execute.mockResolvedValueOnce([{ id: "job-old" }, { id: "job-new" }]);
    const log = new SqlDeviceCommandLog({ persistence: { backend: "mikro-orm" }, db: {} } as never);
    expect(await log.ordersMissingLiveNotice(NOW, 50)).toEqual(["job-old", "job-new"]);
    const sql = String(execute.mock.calls[0]![0]).replace(/\s+/g, " ");
    expect(sql).toContain("join fleet_devices d on d.id::text = a.fleet_device_id::text and d.vehicle_id is not null");
    expect(sql).toContain("order by o.completed_at asc");
  });
});

describe("the SMS password placeholder", () => {
  const system = { server_address: "h", server_port: "1", imei: null, password: null };
  it("is never asked of the installer", () => {
    expect(inputsFor("HBT,{password},{heartbeat_minutes}#", system)).toEqual(["heartbeat_minutes"]);
    expect(inputsFor("HBT,{sms_password}#", { ...system, password: "known" })).toEqual([]);
  });

  it("is refused in a send when the model has no SMS password, even if one is typed", () => {
    expect(() => fillCommand("HBT,{password},3#", system, { password: "123456" })).toThrow("the model has none");
    expect(fillCommand("HBT,{password},3#", { ...system, password: "123456" })).toBe("HBT,123456,3#");
    expect(fillCommand("HBT,3#", system)).toBe("HBT,3#");
  });
});
