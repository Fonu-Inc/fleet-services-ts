import { describe, expect, it, vi } from "vitest";
import { signBusEvent, type BusHandler, type EventBus, type EventEnvelope } from "@shared/eventbus";
import { DeviceTelemetryListener } from "../../../apps/fleet/src/device-telemetry.listener";
import { Device } from "../../../apps/fleet/src/contexts/fleet/devices/domain/entities/device.entity";
import { InMemoryDeviceRepository } from "../../../apps/fleet/src/contexts/fleet/devices/infrastructure/repositories/in-memory-device.repository";
import { RecordDeviceTelemetryUseCase } from "../../../apps/fleet/src/contexts/fleet/devices/application/use-cases/record-device-telemetry.use-case";

const TENANT = "tenant-1";
const SECRET = "bus-secret";
const config = { eventSigningSecret: SECRET, eventAcceptUnsigned: false, fleet: { deviceVerificationWindowMinutes: 180 } } as never;

function makeDevice(overrides: Partial<Parameters<typeof Device.create>[0]> = {}) {
  return Device.create({
    id: "dev-1",
    imei: "359779090012345",
    manufacturer: "Teltonika",
    model: "FMB920",
    firmwareVersion: "3.28.07",
    tenantId: TENANT,
    lifecycleStatus: "configured",
    vehicleId: null,
    signalStrength: null,
    batteryLevel: null,
    lastSeen: null,
    assignedAt: null,
    verificationStatus: "waiting",
    verificationDeadline: "2026-08-25T12:00:00.000Z",
    ...overrides,
  });
}

class FakeEventBus implements EventBus {
  private handlers = new Map<string, BusHandler>();

  async publish(): Promise<void> {}

  async isReady(): Promise<boolean> {
    return true;
  }

  async subscribe(subject: string, handler: BusHandler) {
    this.handlers.set(subject, handler);
    return async () => {};
  }

  async emit(envelope: EventEnvelope, signed = true) {
    const subject = `tm.${envelope.tenant_id}.${envelope.type}`;
    const handler = this.handlers.get(`tm.*.${envelope.type}`);
    if (handler) await handler(signed ? signBusEvent(SECRET, subject, envelope) : envelope, { subject });
  }
}

function makeEnvelope(tenantId: string, data: Record<string, unknown>): EventEnvelope {
  return {
    id: "evt-1",
    type: "vehicle.location.updated",
    version: 1,
    occurred_at: "2026-08-25T10:00:00.000Z",
    tenant_id: tenantId,
    data,
  };
}

describe("DeviceTelemetryListener", () => {
  it("verifies a fresh signed heartbeat without GPS, not a stale or mismatched report", async () => {
    const devices = new InMemoryDeviceRepository();
    const device = makeDevice();
    await devices.save(device);
    const bus = new FakeEventBus();
    const verified = vi.fn();
    await new DeviceTelemetryListener(bus, new RecordDeviceTelemetryUseCase(devices, { verified, failed: async () => {} }), config)
      .onApplicationBootstrap();

    const frame = { ...makeEnvelope(TENANT, { device_id: device.id, imei: device.imei, protocol: "gt06" }),
      type: "device.heartbeat.received" };
    await bus.emit({ ...frame, occurred_at: "2026-08-25T08:59:59.000Z" });
    await bus.emit({ ...frame, data: { ...frame.data, imei: "359779090012346" } });
    await bus.emit(frame, false);
    expect((await devices.findById(device.id, TENANT))?.verificationStatus).toBe("waiting");

    await bus.emit(frame);
    expect((await devices.findById(device.id, TENANT))?.toPrimitives()).toMatchObject({
      verificationStatus: "verified", lastSeen: frame.occurred_at, reportedProtocol: "gt06",
    });
    expect(verified).toHaveBeenCalledTimes(1);
  });

  it("records the reported protocol from the event onto the device", async () => {
    const devices = new InMemoryDeviceRepository();
    await devices.save(makeDevice());
    const bus = new FakeEventBus();
    const listener = new DeviceTelemetryListener(bus, new RecordDeviceTelemetryUseCase(devices, { verified: async () => {}, failed: async () => {} }), config);
    await listener.onApplicationBootstrap();

    await bus.emit(makeEnvelope(TENANT, { device_id: "dev-1", protocol: "teltonika" }));

    const updated = await devices.findById("dev-1", TENANT);
    expect(updated?.reportedProtocol).toBe("teltonika");
    expect(updated?.verificationStatus).toBe("verified");
  });

  it("leaves reportedProtocol untouched when the event carries none", async () => {
    const devices = new InMemoryDeviceRepository();
    await devices.save(makeDevice({ verificationStatus: "verified", reportedProtocol: "teltonika" }));
    const bus = new FakeEventBus();
    const listener = new DeviceTelemetryListener(bus, new RecordDeviceTelemetryUseCase(devices, { verified: async () => {}, failed: async () => {} }), config);
    await listener.onApplicationBootstrap();

    await bus.emit(makeEnvelope(TENANT, { device_id: "dev-1" }));

    const updated = await devices.findById("dev-1", TENANT);
    expect(updated?.reportedProtocol).toBe("teltonika");
  });

  it("stores signal and battery percent and keeps them when a later report has none", async () => {
    const devices = new InMemoryDeviceRepository();
    await devices.save(makeDevice({ verificationStatus: "verified", lastSeen: "2026-08-25T09:00:00.000Z" }));
    const bus = new FakeEventBus();
    const listener = new DeviceTelemetryListener(bus, new RecordDeviceTelemetryUseCase(devices, { verified: async () => {}, failed: async () => {} }), config);
    await listener.onApplicationBootstrap();

    await bus.emit(makeEnvelope(TENANT, { device_id: "dev-1", signal_strength: 80, battery_level: 104 }));
    expect((await devices.findById("dev-1", TENANT))?.toPrimitives()).toMatchObject({ signalStrength: 80, batteryLevel: 100 });

    await bus.emit({ ...makeEnvelope(TENANT, { device_id: "dev-1" }), occurred_at: "2026-08-25T10:05:00.000Z" });
    expect((await devices.findById("dev-1", TENANT))?.toPrimitives()).toMatchObject({ signalStrength: 80, batteryLevel: 100 });
  });

  it("ignores an event with neither device id nor imei", async () => {
    const devices = new InMemoryDeviceRepository();
    await devices.save(makeDevice());
    const bus = new FakeEventBus();
    const listener = new DeviceTelemetryListener(bus, new RecordDeviceTelemetryUseCase(devices, { verified: async () => {}, failed: async () => {} }), config);
    await listener.onApplicationBootstrap();

    await bus.emit(makeEnvelope(TENANT, { protocol: "teltonika" }));

    const unchanged = await devices.findById("dev-1", TENANT);
    expect(unchanged?.reportedProtocol).toBeNull();
  });

  it("ignores an unsigned event", async () => {
    const devices = new InMemoryDeviceRepository();
    await devices.save(makeDevice());
    const bus = new FakeEventBus();
    const listener = new DeviceTelemetryListener(bus, new RecordDeviceTelemetryUseCase(devices, { verified: async () => {}, failed: async () => {} }), config);
    await listener.onApplicationBootstrap();

    await bus.emit(makeEnvelope(TENANT, { device_id: "dev-1", protocol: "teltonika" }), false);

    const unchanged = await devices.findById("dev-1", TENANT);
    expect(unchanged?.reportedProtocol).toBeNull();
  });
});

describe("RecordDeviceTelemetryUseCase last-seen debounce", () => {
  const events = { verified: async () => {}, failed: async () => {} };
  const at = (seconds: number) => new Date(Date.parse("2026-08-25T10:00:00.000Z") + seconds * 1000).toISOString();

  it("skips the write inside 30 s for a verified device and writes after", async () => {
    const devices = new InMemoryDeviceRepository();
    await devices.save(makeDevice({ verificationStatus: "verified", lastSeen: at(0) }));
    const save = vi.spyOn(devices, "saveTelemetry");
    const useCase = new RecordDeviceTelemetryUseCase(devices, events);

    await useCase.execute({ tenantId: TENANT, deviceId: "dev-1", reportedAt: at(29) });
    expect(save).not.toHaveBeenCalled();

    await useCase.execute({ tenantId: TENANT, deviceId: "dev-1", reportedAt: at(30) });
    expect(save).toHaveBeenCalledTimes(1);
    expect((await devices.findById("dev-1", TENANT))?.lastSeen).toBe(at(30));
  });

  it("moves lastSeen on a heartbeat whose id is the IMEI, and not on one whose IMEI belongs to another device", async () => {
    const devices = new InMemoryDeviceRepository();
    await devices.save(makeDevice({ verificationStatus: "verified", lastSeen: at(0) }));
    const useCase = new RecordDeviceTelemetryUseCase(devices, events);

    await useCase.execute({ tenantId: TENANT, deviceId: "359779090012345", imei: "359779090012345", reportedAt: at(180), heartbeat: true });
    expect((await devices.findById("dev-1", TENANT))?.lastSeen).toBe(at(180));

    await useCase.execute({ tenantId: TENANT, deviceId: "dev-1", imei: "359779090099999", reportedAt: at(360), heartbeat: true });
    expect((await devices.findById("dev-1", TENANT))?.lastSeen).toBe(at(180));
  });

  it("never debounces first telemetry", async () => {
    const devices = new InMemoryDeviceRepository();
    await devices.save(makeDevice({ lastSeen: at(0) }));

    await new RecordDeviceTelemetryUseCase(devices, events).execute({ tenantId: TENANT, deviceId: "dev-1", reportedAt: at(1) });

    expect((await devices.findById("dev-1", TENANT))?.verificationStatus).toBe("verified");
  });
});

describe("RecordDeviceTelemetryUseCase debounce", () => {
  it("skips the device lookup for a verified device heard from inside the debounce window", async () => {
    const devices = new InMemoryDeviceRepository();
    await devices.save(makeDevice({ verificationStatus: "verified", lastSeen: "2026-08-25T09:00:00.000Z" }));
    const findById = vi.spyOn(devices, "findById");
    const useCase = new RecordDeviceTelemetryUseCase(devices, { verified: async () => {}, failed: async () => {} });
    const fix = (at: string) => useCase.execute({ tenantId: TENANT, deviceId: "dev-1", imei: "359779090012345", reportedAt: at });

    await fix("2026-08-25T10:00:00.000Z");
    await fix("2026-08-25T10:00:10.000Z");
    expect(findById).toHaveBeenCalledTimes(1);

    await fix("2026-08-25T10:00:40.000Z");
    expect(findById).toHaveBeenCalledTimes(2);
    expect((await devices.findById("dev-1", TENANT))?.lastSeen).toBe("2026-08-25T10:00:40.000Z");
  });
});
