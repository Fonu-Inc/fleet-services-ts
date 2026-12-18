import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { isOwnerOperatorLedOrganisation } from "@shared/rbac";
import { ALERT_REPOSITORY, type AlertRepository } from "./contexts/fleet/alerts/domain/alert.repository";
import { TenantFeaturesReader } from "./tenant-features-reader.service";

const SWEEP_INTERVAL_MS = 60_000;
const SWEEP_BATCH = 500;

/**
 * Escalates open alerts nobody acknowledged in time. The scan is across every
 * tenant: an alert belongs to whichever company raised it, not to a default one.
 * Owner operators work alone, so there is no one to escalate to: their tenants
 * are skipped, and a tenant whose account type is not known yet waits a sweep.
 */
@Injectable()
export class AlertEscalationService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AlertEscalationService.name);
  private readonly thresholdMs: number;
  private timer: NodeJS.Timeout | null = null;
  private readonly individualTenants = new Set<string>();

  constructor(
    @Inject(ALERT_REPOSITORY) private readonly repo: AlertRepository,
    @Inject(AppConfigService) config: AppConfigService,
    @Optional() @Inject(TenantFeaturesReader) private readonly tenants?: Pick<TenantFeaturesReader, "organizationType">,
  ) {
    this.thresholdMs = config.fleet.alertEscalationMinutes * 60 * 1000;
  }

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.escalateStale().catch((error) => this.logFailure(error)), SWEEP_INTERVAL_MS);
    this.timer.unref?.();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async escalateStale(now = new Date()): Promise<number> {
    const stale = await this.repo.findOpenTriggeredBefore(
      new Date(now.getTime() - this.thresholdMs),
      SWEEP_BATCH,
      [...this.individualTenants],
    );
    const teamTenants = await this.teamTenants([...new Set(stale.map((alert) => alert.tenantId))]);
    let escalated = 0;
    for (const alert of stale) {
      if (!teamTenants.has(alert.tenantId)) continue;
      if (!(await this.repo.escalateIfOpen(alert.tenantId, alert.id, now))) continue;
      escalated += 1;
      this.logger.warn(`Alert ${alert.id} escalated (tenant=${alert.tenantId} type=${alert.type})`);
    }
    return escalated;
  }

  private async teamTenants(tenantIds: string[]): Promise<Set<string>> {
    const reader = this.tenants;
    if (!reader) return new Set(tenantIds);
    const types = await Promise.all(tenantIds.map(async (tenantId) => [tenantId, await reader.organizationType(tenantId)] as const));
    const team = new Set<string>();
    for (const [tenantId, type] of types) {
      if (type === undefined) continue;
      if (isOwnerOperatorLedOrganisation(type)) this.individualTenants.add(tenantId);
      else team.add(tenantId);
    }
    return team;
  }

  private logFailure(error: unknown): void {
    this.logger.warn(`alert_escalation_failed:${error instanceof Error ? error.message : "unknown"}`);
  }
}
