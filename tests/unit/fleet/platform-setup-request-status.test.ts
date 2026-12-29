import { ConflictException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { DeviceSetupRequest, type DeviceSetupRequestStatus } from "../../../apps/fleet/src/contexts/fleet/device-setup-requests/domain/entities/device-setup-request.entity";
import { InMemoryDeviceSetupRequestRepository } from "../../../apps/fleet/src/contexts/fleet/device-setup-requests/infrastructure/repositories/in-memory-device-setup-request.repository";
import { PlatformSetupRequestStatusUseCases } from "../../../apps/fleet/src/contexts/fleet/device-setup-requests/application/use-cases/platform-setup-request-status.use-cases";

async function seeded(status: DeviceSetupRequestStatus) {
  const repo = new InMemoryDeviceSetupRequestRepository();
  const created = DeviceSetupRequest.create({ id: "r1", tenantId: "t1", referenceNumber: "DVR-100001", useCase: "Tracking" });
  await repo.save(DeviceSetupRequest.fromPrimitives({ ...created.toPrimitives(), status }));
  return { repo, useCases: new PlatformSetupRequestStatusUseCases(repo) };
}

describe("platform setup request status changes", () => {
  it("refuses a change the request's status does not allow", async () => {
    const { repo, useCases } = await seeded("under_review");
    await expect(useCases.startInstallation("r1", "t1", "inst-1", null)).rejects.toBeInstanceOf(ConflictException);
    await expect(useCases.confirmPayment("r1", "t1", "paid")).rejects.toBeInstanceOf(ConflictException);
    expect((await repo.findById("r1", "t1"))?.status).toBe("under_review");
  });

  it("accepts a repeat without recording it twice", async () => {
    const { repo, useCases } = await seeded("ready_for_installation");
    await useCases.startInstallation("r1", "t1", "inst-1", "Assigned");
    const again = await useCases.startInstallation("r1", "t1", "inst-1", "Assigned");
    expect(again).toMatchObject({ status: "installation_in_progress", assignedTo: "inst-1" });
    expect((await repo.findById("r1", "t1"))!.toPrimitives().timeline.filter((t) => t.status === "installation_in_progress")).toHaveLength(1);
    await expect(useCases.startInstallation("r1", "t1", "inst-2", null)).rejects.toBeInstanceOf(ConflictException);
  });

  it("completes a stock installation straight from ready", async () => {
    const { useCases } = await seeded("ready_for_installation");
    expect(await useCases.completeInstallation("r1", "t1", "Installation completed")).toMatchObject({ status: "completed" });
  });

  it("records a paid pay-first order as ready for installation, once", async () => {
    const repo = new InMemoryDeviceSetupRequestRepository();
    const useCases = new PlatformSetupRequestStatusUseCases(repo);
    const order = {
      tenantId: "t1", organisationName: "Acme", requestingEmail: "a@example.test", manufacturer: "TrackerKing", model: "EC33",
      quantity: 2, pickupLocationId: "pickup-1", state: "Lagos", note: "Paid device order ORD-1",
    };
    const first = await useCases.recordPaidOrder("ORD-1", order);
    expect(first).toMatchObject({ id: "ORD-1", status: "ready_for_installation", quantity: 2, pickupLocationId: "pickup-1" });
    const again = await useCases.recordPaidOrder("ORD-1", order);
    expect(again.referenceNumber).toBe(first.referenceNumber);
  });
});
