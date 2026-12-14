import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { randomUUID } from "node:crypto";
import { AuditLogService, type AuditEntry } from "./audit-log.service";
import { busVerifier } from "./verified-bus-handler";
import { errorMessage, orFallback } from "@shared/errors";

@Injectable()
export class AuditEventListener implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AuditEventListener.name);
  private readonly unsubs: Array<() => Promise<void>> = [];

  constructor(
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async onApplicationBootstrap() {
    const verified = busVerifier(this.config, this.logger);
    const [u1, u2] = await Promise.all([
      this.bus.subscribe("tm.*.job.status.changed", verified(async (event) => {
        const d = event.data as Record<string, unknown>;
        const entry: Omit<AuditEntry, "id"> = {
          tenantId: event.tenant_id,
          entityType: "job",
          entityId: String(d["job_id"] ?? ""),
          action: `status.changed.${d["new_status"]}`,
          actorId: String(event.actor?.["id"] ?? "system"),
          metadata: {
            previousStatus: d["previous_status"],
            newStatus: d["new_status"],
            assignedDriverId: d["assigned_driver_id"],
            reason: d["reason"],
          },
          occurredAt: event.occurred_at,
        };
        await this.audit.record(entry);
        await this.publishCentralActivity(event.tenant_id, {
          service: "dispatch",
          action: "job.status.changed",
          entityType: entry.entityType,
          entityId: entry.entityId,
          summary: `Job status changed to ${String(d["new_status"] ?? "").trim() || "unknown"}`,
          actorId: entry.actorId,
          metadata: entry.metadata,
          occurredAt: entry.occurredAt,
        });
      }), "audit_log"),
      this.bus.subscribe("tm.*.alert.triggered", verified(async (event) => {
        const d = event.data as Record<string, unknown>;
        const entry: Omit<AuditEntry, "id"> = {
          tenantId: event.tenant_id,
          entityType: "alert",
          entityId: event.id,
          action: "alert.triggered",
          actorId: "system",
          metadata: { type: d["alert_type"], severity: d["severity"], vehicleId: d["vehicle_id"] },
          occurredAt: event.occurred_at,
        };
        await this.audit.record(entry);
        await this.publishCentralActivity(event.tenant_id, {
          service: "tracking",
          action: "alert.triggered",
          entityType: entry.entityType,
          entityId: entry.entityId,
          summary: "Fleet alert triggered",
          actorId: entry.actorId,
          metadata: entry.metadata,
          occurredAt: entry.occurredAt,
        });
      }), "audit_log"),
    ]);

    this.unsubs.push(u1, u2);
    this.logger.log("Audit event listeners active");
  }

  async onApplicationShutdown() {
    await Promise.allSettled(this.unsubs.map((u) => u()));
  }

  private async publishCentralActivity(
    tenantId: string,
    activity: {
      service: string;
      action: string;
      entityType: string;
      entityId: string;
      summary: string;
      actorId: string;
      metadata: Record<string, unknown>;
      occurredAt: string;
    },
  ) {
    await orFallback(
      () => this.bus.publish(`tm.${tenantId}.activity.logged`, {
          id: randomUUID(),
          type: "activity.logged",
          version: 1,
          occurred_at: activity.occurredAt,
          tenant_id: tenantId,
          actor: activity.actorId ? { id: activity.actorId, role: activity.actorId === "system" ? "system" : undefined } : undefined,
          data: {
            service: activity.service,
            action: activity.action,
            entity_type: activity.entityType,
            entity_id: activity.entityId,
            summary: activity.summary,
            metadata: activity.metadata,
          },
      }),
      undefined,
      (error) => this.logger.warn("central_activity_publish_failed", { tenantId, action: activity.action, error: errorMessage(error) }),
    );
  }
}
