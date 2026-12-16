import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { runIfLockFree } from "@shared/db";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { getFleetOrm } from "./contexts/fleet/shared/infrastructure/persistence/fleet-orm";
import {
  COMPLIANCE_DOCUMENT_REPOSITORY,
  REMINDER_STEPS,
  daysUntil,
  reminderStep,
  type ComplianceDocumentRepository,
  type StoredComplianceDocument,
} from "./compliance-document.repository";
import { lagosToday } from "./utils/lagos-date";
import { errorMessage, orFallback } from "@shared/errors";

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const COMPLIANCE_REMINDER_LOCK_ID = 8_246_113_070_042;
export const VEHICLE_DOCUMENT_EXPIRED_ALERT = "vehicle_document_expired";

type SweepResult = { tenants: number; documents: number; expiredAlerts: number };
const NOTHING_SENT: SweepResult = { tenants: 0, documents: 0, expiredAlerts: 0 };

/**
 * Announces compliance documents as they near expiry, and raises an alert once
 * one has expired.
 *
 * One reminder event per tenant carrying that tenant's documents, so the
 * recipient list is resolved by the service that owns users. Fleet does not
 * know who belongs to an account and deliberately does not look.
 *
 * Reminders go out at 30, 14, 7 and 1 days left; the sweep stamps the step
 * sent, and a missed step is caught up by the next one. Changing the expiry
 * clears the stamps. A sweep holds an advisory lock, so two replicas never
 * read the same unstamped rows at once.
 */
@Injectable()
export class ComplianceReminderSweepService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ComplianceReminderSweepService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(COMPLIANCE_DOCUMENT_REPOSITORY)
    private readonly repo: ComplianceDocumentRepository,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      void this.run();
    }, SWEEP_INTERVAL_MS);
    this.timer.unref?.();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async run(): Promise<SweepResult> {
    return orFallback(async () => {
      if (this.config.persistence.backend !== "mikro-orm") return await this.sweep();
      const orm = await getFleetOrm(this.config.db);
      const result = await runIfLockFree(orm, COMPLIANCE_REMINDER_LOCK_ID, () => this.sweep());
      return result.acquired ? result.value : NOTHING_SENT;
    }, NOTHING_SENT, (error) => this.logger.error(`compliance_reminder_sweep_failed:${errorMessage(error)}`));
  }

  private async sweep(): Promise<SweepResult> {
    const today = lagosToday();
    const due = await this.repo.findDueForReminder(today);
    const byTenant = this.groupByTenant(due);
    let announced = 0;
    for (const [tenantId, docs] of byTenant) {
      if (await this.announce(tenantId, docs, today)) announced += docs.length;
    }

    const alerted = await this.alertExpired(today);
    if (due.length > 0 || alerted > 0) {
      this.logger.log(`compliance_reminder_sweep:tenants=${byTenant.size}:documents=${announced}:expired_alerts=${alerted}`);
    }
    return { tenants: byTenant.size, documents: announced, expiredAlerts: alerted };
  }

  private groupByTenant(
    docs: StoredComplianceDocument[],
  ): Map<string, StoredComplianceDocument[]> {
    const grouped = new Map<string, StoredComplianceDocument[]>();
    for (const doc of docs) {
      const bucket = grouped.get(doc.tenantId);
      if (bucket) bucket.push(doc);
      else grouped.set(doc.tenantId, [doc]);
    }
    return grouped;
  }

  private async announce(
    tenantId: string,
    docs: StoredComplianceDocument[],
    today: string,
  ): Promise<boolean> {
    const reminders = docs.map((doc) => {
      const daysLeft = daysUntil(doc.expiryDate!, today);
      return { doc, daysLeft, offset: reminderStep(daysLeft) ?? REMINDER_STEPS[0] };
    });
    try {
      await this.bus.publish(`tm.${tenantId}.compliance.documents.expiring`, {
        id: randomUUID(),
        type: "compliance.documents.expiring",
        version: 1,
        occurred_at: new Date().toISOString(),
        tenant_id: tenantId,
        data: {
          // The recipient list is left to the service that owns users: every
          // active user on this account, since roles are not guaranteed filled.
          audience: "all_active_tenant_users",
          documents: reminders.map(({ doc, daysLeft, offset }) => ({
            id: doc.id,
            vehicle_id: doc.vehicleId,
            document_type: doc.documentType,
            document_name: doc.documentName,
            expiry_date: doc.expiryDate,
            days_left: daysLeft,
            reminder_offset: offset,
            already_expired: false,
          })),
        },
      });
    } catch (error) {
      // Leave the documents unstamped so the next sweep retries them.
      this.logger.warn(
        `compliance_reminder_publish_failed:tenant=${tenantId}:${(error as Error).message}`,
      );
      return false;
    }

    await this.repo.markReminded(reminders.map(({ doc, offset }) => ({ id: doc.id, offset })), new Date());
    return true;
  }

  private async alertExpired(today: string): Promise<number> {
    const expired = await this.repo.findExpiredUnalerted(today);
    let raised = 0;
    for (const doc of expired) {
      try {
        await this.bus.publish(`tm.${doc.tenantId}.alert.triggered`, {
          id: randomUUID(),
          type: "alert.triggered",
          version: 1,
          occurred_at: new Date().toISOString(),
          tenant_id: doc.tenantId,
          data: {
            alert_type: VEHICLE_DOCUMENT_EXPIRED_ALERT,
            severity: "high",
            vehicle_id: doc.vehicleId,
            document_id: doc.id,
            document_type: doc.documentType,
            document_name: doc.documentName,
            expiry_date: doc.expiryDate,
          },
        });
      } catch (error) {
        this.logger.warn(`compliance_expired_alert_failed:document=${doc.id}:${errorMessage(error)}`);
        continue;
      }
      await this.repo.markExpiredAlerted([doc.id], new Date());
      raised += 1;
    }
    return raised;
  }
}
