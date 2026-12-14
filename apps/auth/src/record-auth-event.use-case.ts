import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { ipMatchesAny } from '@shared/http';
import { ID_GENERATOR } from './contexts/auth/session';
import type { IdGenerator } from './contexts/auth/session/domain/ports/id-generator.port';
import {
  AUTH_EVENT_REPOSITORY,
  type AuthEventRepository,
  type AuthEventStatus,
  type AuthEventType,
  type AuthFailureReason,
} from './auth-event.repository';
import {
  AUTO_BLOCK_RULE_REPOSITORY,
  type AutoBlockRuleRepository,
} from './auto-block-rule.repository';
import { resolveTriggeredRule } from './auto-block-evaluation';
import {
  BLOCKED_IP_REPOSITORY,
  SYSTEM_BLOCK_ACTOR,
  type BlockedIpRepository,
} from './blocked-ip.repository';
import {
  SECURITY_EVENT_REPOSITORY,
  type SecurityEventRepository,
} from './security-event.repository';
import { PlatformAlertPublisher } from './platform-alert.publisher';
import { ActivityLogService } from './activity-log.service';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { errorMessage, orFallback } from '@shared/errors';

export type RecordAuthEventCommand = {
  tenantId: string | null;
  userId: string | null;
  email: string | null;
  eventType: AuthEventType;
  status: AuthEventStatus;
  failureReason?: AuthFailureReason | null;
  ipAddress: string;
  userAgent: string | null;
};

// account_locked covers both a disabled account and an audience mismatch
// (e.g. a superadmin hitting the tenant login endpoint with their correct
// password) — neither is a credential-guessing signal. A wrong second-factor
// code has its own per-account cooldown, which a block would pre-empt.
const NON_BLOCKING_FAILURES: ReadonlyArray<AuthFailureReason | null | undefined> = ['account_locked', 'mfa_failed', 'rate_limited'];

// Refused requests are logged but never counted: a signed-in user's page that
// calls a route outside its portal is a UI fault, not a credential guess.
function countsTowardBlocking(command: RecordAuthEventCommand): boolean {
  return command.status === 'failed' && command.eventType === 'login' && !NON_BLOCKING_FAILURES.includes(command.failureReason);
}

/**
 * Writes one auth event, and, for a failed login, checks whether that push
 * this IP past an enabled auto-block rule's threshold. Never throws — an
 * auth attempt that already happened must not be undone by a logging
 * failure, matching PlatformAlertPublisher's own fail-soft contract.
 */
@Injectable()
export class RecordAuthEventUseCase {
  private readonly logger = new Logger(RecordAuthEventUseCase.name);

  constructor(
    @Inject(AUTH_EVENT_REPOSITORY) private readonly authEvents: AuthEventRepository,
    @Inject(AUTO_BLOCK_RULE_REPOSITORY) private readonly rules: AutoBlockRuleRepository,
    @Inject(BLOCKED_IP_REPOSITORY) private readonly blockedIps: BlockedIpRepository,
    @Inject(SECURITY_EVENT_REPOSITORY) private readonly securityEvents: SecurityEventRepository,
    @Inject(ID_GENERATOR) private readonly idGenerator: IdGenerator,
    @Inject(PlatformAlertPublisher) private readonly alerts: PlatformAlertPublisher,
    @Optional() @Inject(AppConfigService) private readonly config?: AppConfigService,
    @Optional() @Inject(ActivityLogService) private readonly activityLog?: ActivityLogService,
  ) {}

  async execute(command: RecordAuthEventCommand): Promise<void> {
    await orFallback(async () => {
      const newIp = await this.isNewSignInIp(command);
      await this.authEvents.save({
        id: this.idGenerator.generate(),
        tenantId: command.tenantId,
        userId: command.userId,
        email: command.email,
        eventType: command.eventType,
        status: command.status,
        failureReason: command.failureReason ?? null,
        ipAddress: command.ipAddress,
        userAgent: command.userAgent,
        occurredAt: new Date(),
      });

      if (command.eventType === 'login' && command.status === 'failed') {
        await this.recordFailedSignIn(command);
      }
      if (newIp) await this.alertNewSignInIp(command);
      if (countsTowardBlocking(command)) {
        await this.evaluateAutoBlock(command.ipAddress);
      }
    }, undefined, (error) => {
      this.logger.warn(`auth_event_record_failed:${errorMessage(error)}`);
    });
  }

  /** A successful sign-in from an address this account has not signed in from before. */
  private async isNewSignInIp(command: RecordAuthEventCommand): Promise<boolean> {
    if (command.eventType !== 'login' || command.status !== 'success' || !command.userId) return false;
    const history = await this.authEvents.loginHistoryFor(command.userId, command.ipAddress);
    return history.signedInBefore && !history.fromThisIp;
  }

  // Low severity: delivered only when the admin turns on Suspicious Activity alerts.
  private async alertNewSignInIp(command: RecordAuthEventCommand): Promise<void> {
    await this.alerts.raise({
      alertType: 'security_alerts',
      severity: 'low',
      subject: `Sign-in from a new IP address for ${command.email ?? 'an account'}`,
      body: `${command.email ?? 'An account'} signed in from ${command.ipAddress}, an address it has not used before.`,
      context: { userId: command.userId, tenantId: command.tenantId, ipAddress: command.ipAddress },
    });
  }

  // Failed sign-ins live in auth_events; the audit trail gets them too so the
  // Security Events view shows attempts, not only successes.
  private async recordFailedSignIn(command: RecordAuthEventCommand): Promise<void> {
    await this.activityLog?.record({
      tenantId: command.tenantId ?? SYSTEM_TENANT_ID,
      service: 'auth',
      action: 'auth.login.failed',
      entityType: 'user',
      entityId: command.userId ?? command.email ?? command.ipAddress,
      summary: `Failed sign-in${command.email ? ` for ${command.email}` : ''}`,
      actorId: command.userId,
      actorEmail: command.email,
      ipAddress: command.ipAddress,
      userAgent: command.userAgent,
      severity: 'medium',
      outcome: 'failure',
      metadata: { failureReason: command.failureReason ?? null },
    });
  }

  private readonly evaluating = new Set<string>();

  private async evaluateAutoBlock(ipAddress: string): Promise<void> {
    if (ipMatchesAny(ipAddress, this.config?.ipBlockAllowlist ?? [])) return;
    // Parallel failures from one IP would each insert a block row.
    if (this.evaluating.has(ipAddress)) return;
    this.evaluating.add(ipAddress);
    try {
      await this.evaluateUnlocked(ipAddress);
    } finally {
      this.evaluating.delete(ipAddress);
    }
  }

  private async evaluateUnlocked(ipAddress: string): Promise<void> {
    const alreadyBlocked = await this.blockedIps.findActiveByIp(ipAddress);
    if (alreadyBlocked) return;

    const enabledRules = await this.rules.findEnabledInOrder();
    const now = new Date();

    // resolveTriggeredRule's callback is synchronous, so counts per distinct
    // window are fetched up front and looked up during the precedence walk.
    const counted = new Map<number, number>();
    for (const rule of enabledRules) {
      if (!counted.has(rule.windowMinutes)) {
        const windowStart = new Date(now.getTime() - rule.windowMinutes * 60_000);
        counted.set(rule.windowMinutes, await this.authEvents.countFailuresFromIp(ipAddress, windowStart));
      }
    }
    const decision = resolveTriggeredRule(enabledRules, (rule) => counted.get(rule.windowMinutes) ?? 0);
    if (!decision) {
      await this.warnBeforeBlock(ipAddress, enabledRules, counted);
      return;
    }

    const expiresAt = decision.durationHours == null ? null : new Date(now.getTime() + decision.durationHours * 3_600_000);
    await this.blockedIps.save({
      id: this.idGenerator.generate(),
      ipAddress,
      reason: `Auto-blocked by rule "${decision.ruleName}"`,
      blockType: expiresAt ? 'temporary' : 'permanent',
      blockedAt: now,
      expiresAt,
      blockedBy: SYSTEM_BLOCK_ACTOR,
      unblockedAt: null,
      unblockedBy: null,
    });

    await this.securityEvents.save({
      id: this.idGenerator.generate(),
      eventType: 'ip_auto_blocked',
      severity: 'high',
      tenantId: null,
      summary: `IP ${ipAddress} auto-blocked by rule "${decision.ruleName}"`,
      relatedEntityType: 'blocked_ip',
      relatedEntityId: ipAddress,
      metadata: { ruleId: decision.ruleId, ipAddress },
      occurredAt: now,
    });

    await this.activityLog?.record({
      tenantId: SYSTEM_TENANT_ID,
      service: 'auth',
      action: 'security.ip.auto_blocked',
      entityType: 'blocked_ip',
      entityId: ipAddress,
      summary: `IP ${ipAddress} auto-blocked by rule "${decision.ruleName}"`,
      actorId: SYSTEM_BLOCK_ACTOR,
      ipAddress,
      severity: 'high',
      metadata: { ruleId: decision.ruleId },
    });

    await this.alerts.raise({
      alertType: 'security_alerts',
      severity: 'high',
      subject: `IP ${ipAddress} auto-blocked`,
      body: `Rule "${decision.ruleName}" blocked ${ipAddress} after repeated failed logins.`,
      context: { ipAddress, ruleId: decision.ruleId },
    });
  }

  /** One failure short of a rule's block: a medium alert, sent once as the count passes that mark. */
  private async warnBeforeBlock(
    ipAddress: string,
    rules: Array<{ enabled: boolean; maxAttempts: number; windowMinutes: number; name: string }>,
    counted: Map<number, number>,
  ): Promise<void> {
    const rule = rules.find(
      (candidate) => candidate.enabled && counted.get(candidate.windowMinutes) === candidate.maxAttempts - 1,
    );
    if (!rule) return;
    await this.alerts.raise({
      alertType: 'security_alerts',
      severity: 'medium',
      subject: `Repeated failed sign-ins from ${ipAddress}`,
      body: `${ipAddress} has ${rule.maxAttempts - 1} failed sign-ins in ${rule.windowMinutes} minutes, one short of rule "${rule.name}" blocking it.`,
      context: { ipAddress, rule: rule.name },
    });
  }
}
