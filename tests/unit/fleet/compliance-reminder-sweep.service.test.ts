import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ComplianceReminderSweepService,
  VEHICLE_DOCUMENT_EXPIRED_ALERT,
} from "../../../apps/fleet/src/compliance-reminder-sweep.service";
import {
  dueReminderStep,
  isExpiredUnalerted,
  reminderStep,
  type ComplianceDocumentRepository,
  type StoredComplianceDocument,
} from "../../../apps/fleet/src/compliance-document.repository";

const TODAY = "2026-12-16";

function dateIn(days: number, from = TODAY): string {
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function buildDoc(overrides: Partial<StoredComplianceDocument> = {}): StoredComplianceDocument {
  return {
    id: "doc-1",
    tenantId: "tenant-a",
    vehicleId: "veh-1",
    documentType: "vehicle_license",
    documentName: "Vehicle licence",
    issueDate: null,
    expiryDate: dateIn(3),
    reminderDays: 30,
    fileUrl: null,
    fileSize: null,
    notes: null,
    reminderSentAt: null,
    lastReminderOffset: null,
    expiredAlertedAt: null,
    supersededAt: null,
    supersededById: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

class FakeRepo implements ComplianceDocumentRepository {
  constructor(public docs: StoredComplianceDocument[]) {}

  async findDueForReminder(today: string) {
    return this.docs.filter((d) => dueReminderStep(d, today) !== null);
  }
  async markReminded(reminders: { id: string; offset: number }[], sentAt: Date) {
    for (const { id, offset } of reminders) {
      const doc = this.docs.find((d) => d.id === id)!;
      doc.reminderSentAt = sentAt;
      doc.lastReminderOffset = offset;
    }
  }
  async findExpiredUnalerted(today: string) {
    return this.docs.filter((d) => isExpiredUnalerted(d, today));
  }
  async markExpiredAlerted(ids: string[], at: Date) {
    for (const doc of this.docs) if (ids.includes(doc.id)) doc.expiredAlertedAt = at;
  }
  async save() {}
  async findById() {
    return null;
  }
  async findAllByTenant() {
    return [];
  }
  async deleteById() {}
}

describe("reminder steps", () => {
  it("puts the days left in the 30, 14, 7 or 1 day step", () => {
    expect([31, 30, 15, 14, 8, 7, 2, 1, 0, -1].map(reminderStep)).toEqual([null, 30, 30, 14, 14, 7, 7, 1, 1, null]);
  });

  it("sends a step only when it is below the last one sent", () => {
    expect(dueReminderStep(buildDoc({ expiryDate: dateIn(20), lastReminderOffset: null }), TODAY)).toBe(30);
    expect(dueReminderStep(buildDoc({ expiryDate: dateIn(20), lastReminderOffset: 30 }), TODAY)).toBeNull();
    expect(dueReminderStep(buildDoc({ expiryDate: dateIn(10), lastReminderOffset: 30 }), TODAY)).toBe(14);
    expect(dueReminderStep(buildDoc({ expiryDate: dateIn(0), lastReminderOffset: 7 }), TODAY)).toBe(1);
    expect(dueReminderStep(buildDoc({ expiryDate: dateIn(0), lastReminderOffset: 1 }), TODAY)).toBeNull();
  });

  it("catches up a missed step with the current one", () => {
    expect(dueReminderStep(buildDoc({ expiryDate: dateIn(5), lastReminderOffset: 30 }), TODAY)).toBe(7);
  });

  it("never reminds on a superseded, undated or distant document", () => {
    expect(dueReminderStep(buildDoc({ supersededAt: new Date() }), TODAY)).toBeNull();
    expect(dueReminderStep(buildDoc({ expiryDate: null }), TODAY)).toBeNull();
    expect(dueReminderStep(buildDoc({ expiryDate: dateIn(31) }), TODAY)).toBeNull();
  });
});

describe("ComplianceReminderSweepService", () => {
  let bus: { publish: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(`${TODAY}T09:00:00Z`));
    bus = { publish: vi.fn().mockResolvedValue(undefined) };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function build(docs: StoredComplianceDocument[]) {
    const repo = new FakeRepo(docs);
    const service = new ComplianceReminderSweepService(repo, bus as never, {
      persistence: { backend: "in-memory" },
    } as never);
    return { repo, service };
  }

  const reminderCalls = () => bus.publish.mock.calls.filter(([subject]) => String(subject).endsWith("compliance.documents.expiring"));
  const alertCalls = () => bus.publish.mock.calls.filter(([subject]) => String(subject).endsWith("alert.triggered"));

  it("publishes one event per tenant, not one per document", async () => {
    const { service } = build([
      buildDoc({ id: "a1", tenantId: "tenant-a", expiryDate: dateIn(2) }),
      buildDoc({ id: "a2", tenantId: "tenant-a", expiryDate: dateIn(5) }),
      buildDoc({ id: "b1", tenantId: "tenant-b", expiryDate: dateIn(1) }),
    ]);

    const result = await service.run();

    expect(reminderCalls()).toHaveLength(2);
    expect(result).toMatchObject({ tenants: 2, documents: 3 });
  });

  it("carries the days left and stamps the step sent", async () => {
    const { repo, service } = build([buildDoc({ id: "a1", expiryDate: dateIn(12) })]);

    await service.run();

    const [subject, envelope] = reminderCalls()[0]!;
    expect(subject).toBe("tm.tenant-a.compliance.documents.expiring");
    expect(envelope.data.audience).toBe("all_active_tenant_users");
    expect(envelope.data.documents[0]).toMatchObject({ id: "a1", days_left: 12, reminder_offset: 14, already_expired: false });
    expect(repo.docs[0]!.lastReminderOffset).toBe(14);
  });

  it("sends each step once and the next one when it comes due", async () => {
    const { service } = build([buildDoc({ id: "a1", expiryDate: dateIn(20) })]);

    expect((await service.run()).documents).toBe(1);
    expect((await service.run()).documents).toBe(0);

    vi.setSystemTime(new Date(`${dateIn(7)}T09:00:00Z`));
    expect((await service.run()).documents).toBe(1);
    expect(reminderCalls().at(-1)![1].data.documents[0]).toMatchObject({ days_left: 13, reminder_offset: 14 });
  });

  it("ignores documents more than 30 days out", async () => {
    const { service } = build([buildDoc({ id: "far", expiryDate: dateIn(31) })]);

    const result = await service.run();

    expect(result.documents).toBe(0);
    expect(bus.publish).not.toHaveBeenCalled();
  });

  it("leaves documents unstamped when publishing fails, so the next sweep retries", async () => {
    bus.publish.mockRejectedValue(new Error("nats down"));
    const { repo, service } = build([buildDoc({ id: "a1", expiryDate: dateIn(2) })]);

    const result = await service.run();

    expect(result.documents).toBe(0);
    expect(repo.docs[0]!.lastReminderOffset).toBeNull();
  });

  it("skips documents with no expiry date", async () => {
    const { service } = build([buildDoc({ id: "none", expiryDate: null })]);

    const result = await service.run();

    expect(result).toMatchObject({ documents: 0, expiredAlerts: 0 });
  });

  it("raises the expired alert once per document", async () => {
    const { repo, service } = build([buildDoc({ id: "gone", vehicleId: "veh-9", expiryDate: dateIn(-1) })]);

    expect((await service.run()).expiredAlerts).toBe(1);
    expect((await service.run()).expiredAlerts).toBe(0);

    expect(alertCalls()).toHaveLength(1);
    const [subject, envelope] = alertCalls()[0]!;
    expect(subject).toBe("tm.tenant-a.alert.triggered");
    expect(envelope).toMatchObject({ type: "alert.triggered", tenant_id: "tenant-a" });
    expect(envelope.data).toMatchObject({
      alert_type: VEHICLE_DOCUMENT_EXPIRED_ALERT,
      severity: "high",
      vehicle_id: "veh-9",
      document_id: "gone",
    });
    expect(VEHICLE_DOCUMENT_EXPIRED_ALERT).toBe("vehicle_document_expired");
    expect(repo.docs[0]!.expiredAlertedAt).toBeInstanceOf(Date);
    expect(reminderCalls()).toHaveLength(0);
  });

  it("does not alert on a document that expires today", async () => {
    const { service } = build([buildDoc({ id: "today", expiryDate: TODAY, lastReminderOffset: 1 })]);

    expect((await service.run()).expiredAlerts).toBe(0);
  });

  it("retries the alert when publishing fails", async () => {
    bus.publish.mockRejectedValueOnce(new Error("nats down"));
    const { repo, service } = build([buildDoc({ id: "gone", expiryDate: dateIn(-3) })]);

    expect((await service.run()).expiredAlerts).toBe(0);
    expect(repo.docs[0]!.expiredAlertedAt).toBeNull();
    expect((await service.run()).expiredAlerts).toBe(1);
  });
});
