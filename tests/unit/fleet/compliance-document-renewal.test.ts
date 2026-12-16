import { describe, expect, it, beforeEach } from "vitest";
import { ComplianceDocumentsUseCase } from "../../../apps/fleet/src/compliance-documents.use-case";
import type { ComplianceReminderWindowService } from "../../../apps/fleet/src/compliance-reminder-window.service";
import {
  dueReminderStep,
  isExpiredUnalerted,
  type ComplianceDocumentFilters,
  type ComplianceDocumentRepository,
  type StoredComplianceDocument,
} from "../../../apps/fleet/src/compliance-document.repository";

class FakeRepo implements ComplianceDocumentRepository {
  docs = new Map<string, StoredComplianceDocument>();

  async save(doc: StoredComplianceDocument): Promise<void> {
    this.docs.set(doc.id, { ...doc });
  }
  async findById(id: string, tenantId: string): Promise<StoredComplianceDocument | null> {
    const doc = this.docs.get(id);
    return doc && doc.tenantId === tenantId ? { ...doc } : null;
  }
  async findAllByTenant(
    tenantId: string,
    filters?: ComplianceDocumentFilters,
  ): Promise<StoredComplianceDocument[]> {
    return [...this.docs.values()].filter((doc) => {
      if (doc.tenantId !== tenantId) return false;
      if (!filters?.includeSuperseded && doc.supersededAt !== null) return false;
      if (filters?.vehicleId && doc.vehicleId !== filters.vehicleId) return false;
      if (filters?.documentType && doc.documentType !== filters.documentType) return false;
      return true;
    });
  }
  async deleteById(id: string): Promise<void> {
    this.docs.delete(id);
  }
  async findDueForReminder(today: string): Promise<StoredComplianceDocument[]> {
    return [...this.docs.values()].filter((d) => dueReminderStep(d, today) !== null);
  }
  async markReminded(reminders: { id: string; offset: number }[], sentAt: Date): Promise<void> {
    for (const { id, offset } of reminders) Object.assign(this.docs.get(id)!, { reminderSentAt: sentAt, lastReminderOffset: offset });
  }
  async findExpiredUnalerted(today: string): Promise<StoredComplianceDocument[]> {
    return [...this.docs.values()].filter((d) => isExpiredUnalerted(d, today));
  }
  async markExpiredAlerted(ids: string[], at: Date): Promise<void> {
    for (const id of ids) this.docs.get(id)!.expiredAlertedAt = at;
  }
}

const window = { reminderDays: 7 } as ComplianceReminderWindowService;

describe("Compliance document renewal", () => {
  let repo: FakeRepo;
  let useCase: ComplianceDocumentsUseCase;

  beforeEach(async () => {
    repo = new FakeRepo();
    useCase = new ComplianceDocumentsUseCase(repo, window);
  });

  async function seed() {
    return useCase.create("tenant-a", {
      documentType: "insurance",
      documentName: "Insurance 2025",
      vehicleId: "veh-1",
      expiryDate: "2026-09-01",
      fileUrl: "s3://old-scan.pdf",
    });
  }

  it("keeps the old document instead of overwriting it", async () => {
    const original = await seed();

    await useCase.renew("tenant-a", original.id, {
      expiryDate: "2027-09-01",
      fileUrl: "s3://new-scan.pdf",
    });

    const kept = await repo.findById(original.id, "tenant-a");
    expect(kept).not.toBeNull();
    expect(kept?.expiryDate).toBe("2026-09-01");
    expect(kept?.fileUrl).toBe("s3://old-scan.pdf");
  });

  it("creates the replacement under a new id", async () => {
    const original = await seed();

    const renewed = await useCase.renew("tenant-a", original.id, { expiryDate: "2027-09-01" });

    expect(renewed.id).not.toBe(original.id);
    expect(renewed.expiryDate).toBe("2027-09-01");
    expect(renewed.supersededAt).toBeNull();
  });

  it("links the old record to the one that replaced it", async () => {
    const original = await seed();

    const renewed = await useCase.renew("tenant-a", original.id, { expiryDate: "2027-09-01" });

    const kept = await repo.findById(original.id, "tenant-a");
    expect(kept?.supersededAt).toBeInstanceOf(Date);
    expect(kept?.supersededById).toBe(renewed.id);
  });

  it("hides the superseded record from the normal list", async () => {
    const original = await seed();
    await useCase.renew("tenant-a", original.id, { expiryDate: "2027-09-01" });

    const listed = await useCase.list("tenant-a");

    expect(listed).toHaveLength(1);
    expect(listed[0]?.expiryDate).toBe("2027-09-01");
  });

  it("returns the whole chain from history", async () => {
    const original = await seed();
    await useCase.renew("tenant-a", original.id, { expiryDate: "2027-09-01" });

    const chain = await useCase.history("tenant-a");

    expect(chain).toHaveLength(2);
    expect(chain.map((d) => d.expiryDate).sort()).toEqual(["2026-09-01", "2027-09-01"]);
  });

  it("counts only the current document in the summary", async () => {
    const original = await seed();
    await useCase.renew("tenant-a", original.id, { expiryDate: "2027-09-01" });

    const summary = await useCase.summary("tenant-a");

    expect(summary.total).toBe(1);
  });

  it("never reminds on a superseded document", async () => {
    const original = await seed();
    await useCase.renew("tenant-a", original.id, { expiryDate: "2027-09-01" });

    const due = await repo.findDueForReminder("2027-08-25");

    expect(due).toHaveLength(1);
    expect(due[0]?.expiryDate).toBe("2027-09-01");
  });

  it("arms the reminder on the replacement and clears the superseded one", async () => {
    const original = await seed();
    await repo.markReminded([{ id: original.id, offset: 7 }], new Date());
    await repo.markExpiredAlerted([original.id], new Date());

    const renewed = await useCase.renew("tenant-a", original.id, { expiryDate: "2027-09-01" });

    expect(renewed).toMatchObject({ reminderSentAt: null, lastReminderOffset: null, expiredAlertedAt: null });
    expect(await repo.findById(original.id, "tenant-a")).toMatchObject({ lastReminderOffset: null, expiredAlertedAt: null });
  });

  it("clears the reminder stamps when the expiry changes", async () => {
    const original = await seed();
    await repo.markReminded([{ id: original.id, offset: 1 }], new Date());
    await repo.markExpiredAlerted([original.id], new Date());

    const unchanged = await useCase.update("tenant-a", original.id, { notes: "scan" });
    expect(unchanged.lastReminderOffset).toBe(1);

    const moved = await useCase.update("tenant-a", original.id, { expiryDate: "2026-12-01" });
    expect(moved).toMatchObject({ reminderSentAt: null, lastReminderOffset: null, expiredAlertedAt: null });
  });

  it("defaults the new expiry to one year on from the old one", async () => {
    const original = await seed();

    const renewed = await useCase.renew("tenant-a", original.id, {});

    expect(renewed.expiryDate).toBe("2027-09-01");
  });

  it("refuses to renew another tenant's document", async () => {
    const original = await seed();

    await expect(useCase.renew("tenant-b", original.id, {})).rejects.toThrow();
    expect((await repo.findById(original.id, "tenant-a"))?.supersededAt).toBeNull();
  });

  it("supports renewing twice, keeping both older records", async () => {
    const original = await seed();
    const second = await useCase.renew("tenant-a", original.id, { expiryDate: "2027-09-01" });
    await useCase.renew("tenant-a", second.id, { expiryDate: "2028-09-01" });

    expect(await useCase.list("tenant-a")).toHaveLength(1);
    expect(await useCase.history("tenant-a")).toHaveLength(3);
  });

  describe("owner operator scope", () => {
    const owned = new Set(["veh-1"]);

    it("lets an owner operator act on a document for their own vehicle", async () => {
      const original = await seed();

      const renewed = await useCase.renew("tenant-a", original.id, { expiryDate: "2027-09-01" }, owned);

      expect(renewed.expiryDate).toBe("2027-09-01");
    });

    it("reads another vehicle's document as not found for update, delete, renew and file upload", async () => {
      const other = await useCase.create("tenant-a", {
        documentType: "insurance", documentName: "Other", vehicleId: "veh-9", expiryDate: "2026-09-01",
      });

      await expect(useCase.update("tenant-a", other.id, { notes: "x" }, owned)).rejects.toThrow();
      await expect(useCase.delete("tenant-a", other.id, owned)).rejects.toThrow();
      await expect(useCase.renew("tenant-a", other.id, {}, owned)).rejects.toThrow();
      await expect(useCase.setFileUrl("tenant-a", other.id, "s3://x.pdf", null, owned)).rejects.toThrow();
      await expect(useCase.updateReminder("tenant-a", other.id, 5, owned)).rejects.toThrow();
      expect(await repo.findById(other.id, "tenant-a")).not.toBeNull();
    });

    it("refuses a document with no vehicle", async () => {
      const loose = await useCase.create("tenant-a", { documentType: "permit", documentName: "Permit" });

      await expect(useCase.delete("tenant-a", loose.id, owned)).rejects.toThrow();
    });

    it("refuses to create a document for a vehicle they do not own", async () => {
      await expect(
        useCase.create("tenant-a", { documentType: "insurance", documentName: "X", vehicleId: "veh-9" }, owned),
      ).rejects.toThrow();
      await expect(
        useCase.create("tenant-a", { documentType: "insurance", documentName: "X" }, owned),
      ).rejects.toThrow();
    });

    it("refuses to move a document onto a vehicle they do not own", async () => {
      const original = await seed();

      await expect(useCase.update("tenant-a", original.id, { vehicleId: "veh-9" }, owned)).rejects.toThrow();
    });
  });
});
