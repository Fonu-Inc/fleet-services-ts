import { Inject, Injectable } from "@nestjs/common";
import { emailLayout, emailParagraph, emailTable, emailTableRow, MailerService } from "@shared/mailer";
import { COMPLIANCE_DOCUMENT_REPOSITORY, type ComplianceDocumentRepository, type StoredComplianceDocument } from "./compliance-document.repository";
import { VEHICLE_REPOSITORY } from "./contexts/fleet/vehicles";
import type { VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { lagosDayOffset, lagosToday } from "./utils/lagos-date";

export const DEFAULT_COMPLIANCE_LEAD_DAYS = 30;

/**
 * The Send Reminders button: one tenant's documents expiring within the window
 * the user picked, or already expired, mailed to the address they typed. The
 * periodic sweep is separate and still announces every tenant to all its users.
 */
@Injectable()
export class ComplianceReminderSendService {
  constructor(
    @Inject(COMPLIANCE_DOCUMENT_REPOSITORY) private readonly documents: ComplianceDocumentRepository,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(MailerService) private readonly mailer: MailerService,
  ) {}

  async send(
    tenantId: string,
    recipientEmail: string,
    leadDays: number,
    vehicleIds?: string[],
    now: Date = new Date(),
  ): Promise<{ queued: number; recipient: string }> {
    const due = await this.documents.findAllByTenant(tenantId, { expiryDateTo: cutoff(now, leadDays), vehicleIds });
    const expiring = due.filter((doc) => doc.expiryDate);
    if (expiring.length > 0) {
      await this.mailer.send({
        to: recipientEmail,
        kind: "compliance_reminder",
        subject: `${expiring.length} compliance document(s) need attention — FleetPro`,
        template: COMPLIANCE_REMINDER_TEMPLATE,
        variables: {
          leadDays: String(leadDays),
          dueCount: String(expiring.length),
          rows: (await this.rows(tenantId, expiring, now)).join(""),
          year: String(now.getFullYear()),
        },
      });
    }
    return { queued: expiring.length, recipient: recipientEmail };
  }

  private async rows(tenantId: string, docs: StoredComplianceDocument[], now: Date): Promise<string[]> {
    const plates = new Map<string, string>();
    for (const id of new Set(docs.map((doc) => doc.vehicleId).filter((v): v is string => !!v))) {
      const vehicle = await this.vehicles.findById(id, tenantId);
      if (vehicle) plates.set(id, vehicle.plateNumber);
    }
    const today = lagosToday(now);
    return docs.map((doc) => {
      const vehicle = doc.vehicleId ? (plates.get(doc.vehicleId) ?? doc.vehicleId) : "—";
      const when = doc.expiryDate! < today ? `expired ${doc.expiryDate}` : `expires ${doc.expiryDate}`;
      return emailTableRow([escapeHtml(vehicle), escapeHtml(doc.documentName), escapeHtml(doc.documentType), when]);
    });
  }
}

function cutoff(now: Date, leadDays: number): string {
  return lagosDayOffset(leadDays, now);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export const COMPLIANCE_REMINDER_TEMPLATE = emailLayout({
  title: 'Compliance documents expiring',
  preheader: '{{dueCount}} document(s) expire within {{leadDays}} days, or already have.',
  body: [
    emailParagraph('{{dueCount}} document(s) expire within {{leadDays}} days, or already have.'),
    emailTable(['Vehicle', 'Document', 'Type', 'When'], '{{rows}}'),
  ].join('\n'),
});
