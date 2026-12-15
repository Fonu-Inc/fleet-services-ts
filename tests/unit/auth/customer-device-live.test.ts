import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryInstallationOrderRepository } from "@auth/installation";
import type { StoredInstallationOrder } from "@auth/installation/domain/installation-order.repository";
import {
  NotifyCustomerDeviceLiveUseCase,
  deviceLiveMessages,
} from "@auth/installation/application/use-cases/notify-customer-device-live.use-case";

const NOW = new Date("2026-12-15T22:40:00Z");
const VEHICLE = {
  id: "veh-1", registrationNumber: "LSD-123-AB", vehicleType: "truck", make: "Toyota", model: "Hilux",
  year: 2020, chassisNumber: null, color: null,
};

function order(overrides: Partial<StoredInstallationOrder> = {}): StoredInstallationOrder {
  return {
    id: "job-1", orderNumber: "FL-1012", reminderSentAt: null, applicationId: null, tenantId: "tenant-1",
    stockInstallation: { requestId: "req-1", customerName: "Ada", customerEmail: "ada@co.com", vehicles: [VEHICLE] },
    scheduledDate: new Date("2026-12-15T00:00:00Z"), timeSlot: "afternoon", addressLine: "Obafemi Awolowo Way", city: "Ikeja",
    state: "Lagos", siteContactName: "Ada", siteContactPhone: "+2347014452219", notes: null, installerNotes: null,
    installerId: "victor", status: "completed", preExceptionStatus: null, assignedAt: NOW, acceptedAt: NOW, startedAt: NOW,
    issueReportedAt: null, completedAt: NOW, cancelledAt: null, createdAt: NOW, updatedAt: NOW, ...overrides,
  };
}

async function harness(overrides: Partial<StoredInstallationOrder> = {}, device: Record<string, unknown> = {}) {
  const orders = new InMemoryInstallationOrderRepository();
  const stored = order(overrides);
  await orders.save(stored);
  await orders.replaceAssignments("job-1", [
    { id: "unit-1", orderId: "job-1", deviceIndex: 1, vehicleId: "veh-1", fleetDeviceId: "dev-1", createdAt: NOW },
  ]);
  let linked: string | null = "fleet-veh-9";
  if ("vehicleId" in device) linked = device.vehicleId as string | null;
  const devices = {
    forTenant: vi.fn(async () => new Map([["dev-1", {
      id: "dev-1", imei: "358657106993442", manufacturer: "CNCOTE", model: "TK003", verificationStatus: "verified",
      lastSeen: "2026-12-15T22:33:00Z", heartbeat: "online", ...device, vehicleId: linked,
    }]])),
  };
  const fleet = { handOver: vi.fn(async (..._args: unknown[]) => { linked = "fleet-veh-9"; }) };
  const claimed = new Set<string>();
  const log = {
    check: vi.fn(async () => ({ status: "passed" })),
    claimLiveNotice: vi.fn(async (id: string) => (claimed.has(id) ? false : (claimed.add(id), true))),
  };
  const publisher = { notify: vi.fn(async () => undefined) };
  const bus = { publish: vi.fn(async () => undefined) };
  const config = { app: { tenantAppUrl: "https://app.fleetpro.ng" } };
  const live = new NotifyCustomerDeviceLiveUseCase(
    orders, { findById: vi.fn(), findVehiclesByApplicationId: vi.fn() } as never, devices as never,
    fleet as never, publisher as never, bus as never, config as never, log as never,
  );
  return { live, stored, publisher, bus, log, fleet, orders };
}

describe("telling the customer a tracker is live", () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeEach(async () => { h = await harness(); });

  it("emails, texts and pushes in-app once the unit passed and is on the vehicle", async () => {
    await h.live.forOrder(h.stored, NOW);

    expect(h.publisher.notify).toHaveBeenCalledTimes(2);
    expect(h.publisher.notify).toHaveBeenCalledWith(expect.objectContaining({
      channel: "email", recipient: "ada@co.com", notificationType: "device_live",
    }));
    expect(h.bus.publish).toHaveBeenCalledWith("tm.tenant-1.device.live", expect.objectContaining({
      type: "device.live",
      data: expect.objectContaining({ vehicle_id: "fleet-veh-9", plate: "LSD-123-AB", imei_last4: "3442" }),
    }));
  });

  it("tells them only once per unit", async () => {
    await h.live.forOrder(h.stored, NOW);
    await h.live.forOrder(h.stored, NOW);
    expect(h.bus.publish).toHaveBeenCalledTimes(1);
  });

  it("waits for the completion handover to have fitted the device", async () => {
    h = await harness({}, { vehicleId: null });
    await h.live.forOrder(h.stored, NOW);
    expect(h.bus.publish).not.toHaveBeenCalled();
    expect(h.log.claimLiveNotice).not.toHaveBeenCalled();
  });

  it("links the device to the vehicle as soon as the unit passes, then tells the customer", async () => {
    h = await harness({ status: "in_progress", completedAt: null }, { vehicleId: null });
    const [unit] = await h.orders.findAssignments("job-1");
    await h.live.forUnit(h.stored, unit!, NOW);

    expect(h.fleet.handOver).toHaveBeenCalledWith("tenant-1", { deviceId: "dev-1", vehicle: VEHICLE });
    expect(h.bus.publish).toHaveBeenCalledWith("tm.tenant-1.device.live", expect.objectContaining({
      data: expect.objectContaining({ vehicle_id: "fleet-veh-9" }),
    }));
  });

  it("sends nothing when the link fails, and the completion handover tells them later", async () => {
    h = await harness({ status: "in_progress", completedAt: null }, { vehicleId: null });
    h.fleet.handOver.mockRejectedValueOnce(new Error("fleet down"));
    const [unit] = await h.orders.findAssignments("job-1");
    await h.live.forUnit(h.stored, unit!, NOW);
    expect(h.publisher.notify).not.toHaveBeenCalled();
    expect(h.log.claimLiveNotice).not.toHaveBeenCalled();

    await h.fleet.handOver("tenant-1", { deviceId: "dev-1", vehicle: VEHICLE } as never);
    await h.live.forOrder({ ...h.stored, status: "completed" }, NOW);
    expect(h.bus.publish).toHaveBeenCalledTimes(1);
  });

  it("does not tell them again when the job completes after the unit passed", async () => {
    h = await harness({ status: "in_progress", completedAt: null }, { vehicleId: null });
    const [unit] = await h.orders.findAssignments("job-1");
    await h.live.forUnit(h.stored, unit!, NOW);
    await h.live.forOrder({ ...h.stored, status: "completed" }, NOW);

    expect(h.bus.publish).toHaveBeenCalledTimes(1);
    expect(h.publisher.notify).toHaveBeenCalledTimes(2);
  });

  it("says nothing when the check failed", async () => {
    h = await harness();
    h.log.check.mockResolvedValue({ status: "failed" });
    await h.live.forOrder(h.stored, NOW);
    expect(h.publisher.notify).not.toHaveBeenCalled();
  });
});

describe("the live notice", () => {
  it("names the vehicle and links to its place on the map", () => {
    const [email, sms] = deviceLiveMessages({
      vehicleName: "Toyota Hilux LSD-123-AB", plate: "LSD-123-AB", fleetVehicleId: "fleet-veh-9",
      device: { manufacturer: "CNCOTE", model: "TK003", imei: "358657106993442" },
      connectedAt: new Date("2026-12-15T22:33:00Z"), orderNumber: "FL-1012",
    }, "ada@co.com", "+2347014452219", "https://app.fleetpro.ng");

    expect(email!.content.startsWith("Your tracker on LSD-123-AB is live\n\n")).toBe(true);
    expect(email!.content).toContain("https://app.fleetpro.ng/map?vehicle=fleet-veh-9");
    expect(email!.content).toContain("•••• 3442");
    expect(email!.content).not.toContain("358657106993442");
    expect(sms).toMatchObject({ channel: "sms", recipient: "+2347014452219" });
    expect(sms!.content).toContain("LSD-123-AB");
  });
});
