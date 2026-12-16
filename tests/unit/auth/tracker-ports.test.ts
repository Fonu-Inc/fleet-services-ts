import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryInstallationOrderRepository } from "@auth/installation";
import type { StoredInstallationOrder } from "@auth/installation/domain/installation-order.repository";
import type { DeviceCheck } from "@auth/installation/domain/ports/device-command-log.port";
import { DeviceCheckUseCases } from "@auth/installation/application/use-cases/device-check.use-cases";
import { TrackerPortsService } from "@auth/installation/application/services/tracker-ports.service";
import { STILL_ENROLLING, judge, parseGprsSettings } from "@auth/installation/domain/device-check";
import { activePorts, installerPort, rotate, rotationDue, type TrackerPortSettings } from "@auth/installation/domain/tracker-ports";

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

function order(): StoredInstallationOrder {
  return {
    id: "job-1", orderNumber: "FL-1012", reminderSentAt: null, applicationId: null, tenantId: "tenant-1",
    scheduledDate: NOW, timeSlot: "afternoon", addressLine: "Obafemi Awolowo Way", city: "Ikeja", state: "Lagos",
    siteContactName: "Ada", siteContactPhone: "+2347014452219", notes: null, installerNotes: null, installerId: "victor",
    status: "in_progress", preExceptionStatus: null, assignedAt: NOW, acceptedAt: NOW, startedAt: NOW, issueReportedAt: null,
    completedAt: null, cancelledAt: null, createdAt: NOW, updatedAt: NOW,
  };
}

describe("moving a tracker from its enrolment port to its pool port", () => {
  afterEach(() => vi.useRealTimers());

  it("expects the pool port, corrects the enrolment port over GPRS, and passes once the device reads back the pool port", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const orders = new InMemoryInstallationOrderRepository();
    await orders.save(order());
    await orders.replaceAssignments("job-1", [{ id: "unit-1", orderId: "job-1", deviceIndex: 1, vehicleId: "veh-1", fleetDeviceId: "dev-1", createdAt: NOW }]);
    const unit = (await orders.findAssignments("job-1"))[0]!;

    let devicePort = 5117;
    let reply: { text: string; at: Date } | null = null;
    const link = {
      state: vi.fn(async () => ({ configured: true, online: true, gpsFix: { valid: true, fixTime: new Date() }, replies: reply ? [reply] : [] })),
      send: vi.fn(async (_imei: string, command: string) => {
        const server = /^SERVER,\d,[^,]+,(\d+),/.exec(command);
        if (server) devicePort = Number(server[1]);
        const text = command === "GPRSSET#" ? `GPRS,ON;Currently use APN:internet,,;SERVER,1,track.fleetpro.ng,${devicePort}` : "OK";
        reply = { text, at: new Date() };
        return { sent: true, queued: false, reason: null };
      }),
    };
    let saved: DeviceCheck | null = null;
    const log = {
      record: vi.fn(async () => undefined), settle: vi.fn(async () => undefined), startCheck: vi.fn(async () => true),
      saveCheck: vi.fn(async (c: DeviceCheck) => void (saved = c)),
    };
    const guides = { forModels: vi.fn(async () => [{ manufacturer: "CNCOTE", model: "TK003", serverPort: null, smsPasswordSet: false, commands: [] }]) };
    const lookup = { forTenant: vi.fn(async () => new Map([["dev-1", { id: "dev-1", imei: "358657106993442", manufacturer: "CNCOTE", model: "TK003" }]])) };
    const ports = {
      proxyPorts: vi.fn(async () => ({ enrolmentPort: 5117, enrolling: [5117, 5109], maskPorts: [5117, 5109, 5100, 5101, 5102, 5103, 5023], directPort: 5023 })),
      poolPortFor: vi.fn(async () => 5102),
    };
    const checks = new DeviceCheckUseCases(
      orders, { list: vi.fn(async () => ({ items: [] })) } as never, lookup as never, guides as never, log as never, link,
      { fleet: { telemetryIngestHost: "track.fleetpro.ng" } } as never, { execute: vi.fn() } as never, undefined, ports as never,
    );

    const running = checks.run(await checks.unitContext(order(), unit));
    for (let i = 0; i < 20 && !saved; i++) await vi.advanceTimersByTimeAsync(3_000);
    await running;

    expect(ports.poolPortFor).toHaveBeenCalledWith("dev-1", "358657106993442");
    expect(link.send).toHaveBeenCalledWith("358657106993442", "SERVER,1,track.fleetpro.ng,5102,0#");
    expect(saved).toMatchObject({ status: "passed", corrected: true, mismatches: [], expected: { port: 5102, enrollingPorts: [5117, 5109] } });
  });

  it("reports a tracker still on an enrolment port as enrolling, not as a wrong port", () => {
    const expected = { host: "track.fleetpro.ng", port: 5102, apn: null, enrollingPorts: [5117] };
    const facts = { online: true, readBack: parseGprsSettings("SERVER,1,track.fleetpro.ng,5117"), expectedKnown: true, gpsFix: true, expected };
    expect(judge({ ...facts, mismatches: [{ field: "server port", actual: "5117", expected: "5102" }] }).reason).toBe(STILL_ENROLLING);
    expect(judge({ ...facts, mismatches: [{ field: "server port", actual: "5023", expected: "5102" }] }).reason).toBe("Server port doesn't match");
  });
});
