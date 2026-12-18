import { describe, expect, it, vi } from "vitest";
import { Device } from "../../../apps/fleet/src/contexts/fleet/devices/domain/entities/device.entity";
import { InMemoryDeviceRepository } from "../../../apps/fleet/src/contexts/fleet/devices/infrastructure/repositories/in-memory-device.repository";
import { InMemoryAlertRepository } from "../../../apps/fleet/src/contexts/fleet/alerts/infrastructure/in-memory-alert.repository";
import { TrackerSilenceSweepService } from "../../../apps/fleet/src/tracker-silence-sweep.service";

const NOW = new Date("2026-12-18T12:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const base = { manufacturer: "CNCOTE", model: "TK003", firmwareVersion: "1", signalStrength: null, batteryLevel: null, assignedAt: null };

async function build(devices: Array<{ id: string; tenantId: string; vehicleId: string | null; lastSeen: string; lifecycleStatus?: string }>) {
  const repo = new InMemoryDeviceRepository();
  for (const [index, device] of devices.entries()) {
    await repo.save(Device.create({
      ...base,
      imei: `35865710699344${index}`,
      id: device.id,
      tenantId: device.tenantId,
      vehicleId: device.vehicleId,
      lastSeen: device.lastSeen,
      lifecycleStatus: (device.lifecycleStatus ?? (device.vehicleId ? "assigned" : "assignable")) as never,
    }));
  }
  const published: Array<{ subject: string; id: string; data: Record<string, unknown> }> = [];
  const bus = { publish: vi.fn(async (subject: string, envelope: { id: string; data: Record<string, unknown> }) => { published.push({ subject, id: envelope.id, data: envelope.data }); }) };
  const config = { liveTracking: { sweepIntervalSeconds: 60, offlineAfterMinutes: 10 } };
  const sweep = new TrackerSilenceSweepService(bus as never, repo, new InMemoryAlertRepository(), config as never);
  return { sweep, published };
}

describe("TrackerSilenceSweepService", () => {
  it("raises Tracker offline only for a fitted tracker that has sent nothing past the window", async () => {
    const { sweep, published } = await build([
      { id: "quiet", tenantId: "t1", vehicleId: "v1", lastSeen: minutesAgo(12) },
      { id: "talking", tenantId: "t1", vehicleId: "v2", lastSeen: minutesAgo(3) },
      { id: "stock", tenantId: "t1", vehicleId: null, lastSeen: minutesAgo(12) },
      { id: "retired", tenantId: "t1", vehicleId: "v3", lastSeen: minutesAgo(12), lifecycleStatus: "suspended" },
    ]);

    expect(await sweep.sweep(NOW)).toBe(1);
    expect(published).toEqual([{
      subject: "tm.t1.alert.triggered",
      id: `tracker_offline:quiet:${minutesAgo(12)}`,
      data: expect.objectContaining({ alert_type: "tracker_offline", vehicle_id: "v1", device_id: "quiet" }),
    }]);
  });
});
