import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import {
  AdminJobChangesUseCases,
  InMemoryInstallationOrderRepository,
  InMemoryInstallerNotificationRepository,
  InMemoryInstallerRepository,
  InMemoryJobHistory,
  InstallerNotifier,
  type StoredInstaller,
} from "@auth/installation";
import type { StoredInstallationOrder } from "@auth/installation/domain/installation-order.repository";
import { InstallationJobNotFoundError } from "@auth/installation/domain/installation-job.errors";
import { InstallerNotFoundError, InstallerStateError } from "@auth/installation/domain/installer";
import { HandPickNotAllowedError } from "@auth/installation/application/use-cases/admin-job-changes.use-cases";

const NOW = new Date("2026-12-15T10:00:00Z");
const ACTOR = { id: "u1", email: "p@partner.test", role: "DEVICE_PARTNER" };

function installer(id: string, partnerId: string | null): StoredInstaller {
  return {
    id, userId: `user-${id}`, code: `INS-${id}`, firstName: id, lastName: "Obi", fullName: `${id} Obi`,
    email: `${id}@fieldops.ng`, phoneNumber: "+2348031234567", team: "", state: "Lagos", city: "Ikeja", serviceAreas: ["Lagos"],
    capabilities: ["device_installation"], partnerId, photoKey: null, notificationPreferences: null, displayPreferences: null,
    status: "active", maxActiveJobs: 3, lastActivityAt: null, createdAt: NOW, updatedAt: NOW,
  } as StoredInstaller;
}

function order(id: string): StoredInstallationOrder {
  return {
    id, orderNumber: `FL-${id}`, applicationId: `app-${id}`, tenantId: "tenant-1", scheduledDate: new Date("2026-12-20T00:00:00Z"), timeSlot: "morning",
    addressLine: "14 Kudirat Abiola Way", city: "Ikeja", state: "Lagos", siteContactName: "Ada Obi", siteContactPhone: "+2347014452219",
    notes: null, installerNotes: null, installerId: null, status: "unassigned", preExceptionStatus: null, assignedAt: null,
    acceptedAt: null, startedAt: null, issueReportedAt: null, completedAt: null, cancelledAt: null, reminderSentAt: null,
    createdAt: NOW, updatedAt: NOW,
  } as StoredInstallationOrder;
}

async function setup() {
  const installers = new InMemoryInstallerRepository();
  const orders = new InMemoryInstallationOrderRepository();
  const notifier = new InstallerNotifier(installers, new InMemoryInstallerNotificationRepository(orders), { notify: vi.fn(async () => {}), publish: vi.fn(async () => {}) } as never);
  const pool = {
    partnerOfOrder: vi.fn(async (id: string) => (id === "own" || id === "fresh" ? "p1" : "p2")),
    eligible: vi.fn(async (list: StoredInstaller[]) => list.filter((i) => i.id !== "unverified")),
  };
  const history = new InMemoryJobHistory(orders);
  const changes = new AdminJobChangesUseCases(orders, installers, {} as never, { findById: async () => null } as never, {} as never, { record: vi.fn(async () => ({})) } as never, notifier, pool, history);
  for (const i of [installer("ada", "p1"), installer("unverified", "p1"), installer("other", "p2")]) await installers.save(i);
  await orders.save(order("own"));
  await orders.save(order("theirs"));
  await history.noOneLeft("own", "no_free_installer", []);
  await history.noOneLeft("theirs", "no_free_installer", []);
  return { changes, orders, history };
}

describe("a device partner choosing the installer", () => {
  it("puts its own verified installer on a job for its stock once the system found no one, and records who picked", async () => {
    const { changes, history } = await setup();
    expect(await history.pickable(["own"])).toEqual(new Set(["own"]));
    const result = await changes.assignForPartner(ACTOR, "p1", "own", "ada", NOW);
    expect(result).toMatchObject({ status: "scheduled", installer: { id: "ada" } });
    expect((await history.list("own"))[0]).toMatchObject({ step: "picked", installerId: "ada", actorId: "u1" });
    expect(await history.pickable(["own"])).toEqual(new Set());
  });

  it("is refused with its own error while the system is still finding someone or after the job was taken", async () => {
    const { changes, orders } = await setup();
    await orders.save(order("fresh"));
    await expect(changes.assignForPartner(ACTOR, "p1", "fresh", "ada", NOW)).rejects.toBeInstanceOf(HandPickNotAllowedError);
    await changes.assignForPartner(ACTOR, "p1", "own", "ada", NOW);
    await expect(changes.assignForPartner(ACTOR, "p1", "own", "ada", NOW)).rejects.toBeInstanceOf(HandPickNotAllowedError);
  });

  it("is refused when the system found someone after the partner opened the job", async () => {
    const { changes, orders } = await setup();
    const current = (await orders.findById("own"))!;
    await orders.save({ ...current, status: "assigned", installerId: "other", assignedAt: NOW });
    await expect(changes.assignForPartner(ACTOR, "p1", "own", "ada", NOW)).rejects.toBeInstanceOf(HandPickNotAllowedError);
  });

  it("cannot touch another partner's job, another partner's installer, or one without KYC", async () => {
    const { changes } = await setup();
    await expect(changes.assignForPartner(ACTOR, "p1", "theirs", "ada", NOW)).rejects.toBeInstanceOf(InstallationJobNotFoundError);
    await expect(changes.assignForPartner(ACTOR, "p1", "own", "other", NOW)).rejects.toBeInstanceOf(InstallerNotFoundError);
    await expect(changes.assignForPartner(ACTOR, "p1", "own", "unverified", NOW)).rejects.toBeInstanceOf(InstallerStateError);
  });
});
