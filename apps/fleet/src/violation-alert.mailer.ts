import { Inject, Injectable, Logger } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { emailButton, emailDetails, emailLayout, emailParagraph, MailerService } from "@shared/mailer";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { NotificationPreferencesReader } from "./notification-preferences.reader";
import { lagosClock, type Violation, type ViolationRule } from "./violations.domain";
import { errorMessage, orFallback } from "@shared/errors";

/** Who hears about a violation by email: the people push and SMS alerts already go to. */
const ALERT_ROLES = ["OWNER_OPERATOR", "ENTERPRISE_ADMIN", "OPERATIONS_MANAGER", "DISPATCHER"];

/** Emails a raised violation to everyone on the account who keeps vehicle and driver alerts on. */
@Injectable()
export class ViolationAlertMailer {
  private readonly logger = new Logger(ViolationAlertMailer.name);

  constructor(
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(NotificationPreferencesReader) private readonly preferences: NotificationPreferencesReader,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  /** Never throws: a failed email must not undo the violation or stop the other channels. */
  async send(rule: ViolationRule, violation: Violation): Promise<void> {
    await orFallback(async () => {
      const recipients = (await this.preferences.recipients(rule.tenantId, ALERT_ROLES))
        .filter((r) => r.email && r.preferences?.incidentAlerts !== false);
      if (recipients.length === 0) return;
      const vehicle = violation.vehicleId ? await this.vehicles.findById(violation.vehicleId, rule.tenantId) : null;
      const vehicleLabel = vehicle ? [vehicle.make, vehicle.model, vehicle.plateNumber].filter(Boolean).join(" ") : "A vehicle";
      const { date, minutes } = lagosClock(violation.occurredAt);
      const when = `${date} ${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")} (Lagos)`;
      const page = rule.entity === "drivers" ? "/drivers/violations" : "/fleet/violations";
      const variables = {
        vehicle: escapeHtml(vehicleLabel),
        rule: escapeHtml(rule.name),
        recorded: escapeHtml(violation.recordedValue),
        threshold: escapeHtml(violation.threshold),
        severity: violation.severity,
        when,
        link: `${this.config.app.tenantAppUrl.replace(/\/+$/, "")}${page}`,
        year: String(violation.occurredAt.getFullYear()),
      };
      const results = await Promise.allSettled(recipients.map((r) => this.mailer.send({
        to: r.email!,
        kind: "violation_alert",
        subject: `${vehicleLabel}: ${rule.name} violation — FleetPro`,
        template: VIOLATION_ALERT_TEMPLATE,
        variables,
        dedupeKey: `violation:${violation.id}:${r.email}`,
      })));
      for (const result of results) {
        if (result.status === "rejected") this.logger.warn(`violation_email_failed:${violation.id}:${(result.reason as Error)?.message ?? "unknown"}`);
      }
    }, undefined, (error) => this.logger.warn(`violation_email_failed:${violation.id}:${errorMessage(error)}`));
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export const VIOLATION_ALERT_TEMPLATE = emailLayout({
  title: "Violation recorded",
  preheader: "{{vehicle}} broke the rule {{rule}}.",
  body: [
    emailParagraph("{{vehicle}} broke the rule <strong>{{rule}}</strong>."),
    emailDetails([
      ["Recorded", "{{recorded}}"],
      ["Limit", "{{threshold}}"],
      ["Severity", "{{severity}}"],
      ["When", "{{when}}"],
    ]),
    emailButton("View violations", "{{link}}"),
  ].join("\n"),
});
