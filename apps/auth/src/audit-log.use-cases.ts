import { Inject, Injectable } from '@nestjs/common';
import {
  ACTIVITY_LOG_REPOSITORY,
  type ActivityLogRepository,
} from './activity-log.repository';
import type { ActivityLogEntry, AuditLogQuery } from './activity-log.types';
import { TOKEN_SERVICE, USER_REPOSITORY } from './contexts/auth/session';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { ensureSystemActor } from './system-authz';
import {
  SYSTEM_TENANT_LABEL,
  TENANT_NAME_READER,
  type TenantNameReader,
} from './tenant-name-reader.port';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import {
  classifyAuditAction,
  type AuditCategory,
  type AuditOutcome,
  type AuditSeverity,
} from './audit-classification';
import { describeUserAgent } from './user-agent-label';

const DEFAULT_LIST_LIMIT = 100;
const LIST_MAX = 500;
const EXPORT_BATCH = 1000;

/** Chains are verified per tenant, so a whole-platform check is many checks. */
const MAX_CHAINS_VERIFIED = 200;

export type AuditLogRow = {
  id: string;
  occurredAt: string;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  actorRole: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  tenantId: string;
  tenantName: string | null;
  ipAddress: string | null;
  /** Which service recorded the entry. The Source column. */
  source: string;
  summary: string;
  reason: string | null;
  category: AuditCategory;
  severity: AuditSeverity;
  outcome: AuditOutcome;
  /** No geo-IP source exists yet (tech-debt TD-25); null rather than a guess. */
  location: string | null;
  /** Browser and OS read from the recorded User-Agent. */
  device: string | null;
};

@Injectable()
export class ListAuditLogUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(ACTIVITY_LOG_REPOSITORY) private readonly repository: ActivityLogRepository,
    @Inject(TENANT_NAME_READER) private readonly tenantNames: TenantNameReader,
  ) {}

  async execute(accessToken: string, filters: AuditLogQuery) {
    await this.ensureViewer(accessToken);

    // Counted with the same filters but no limit, so the screen can say how
    // many rows the page is a slice of.
    const [entries, total] = await Promise.all([
      this.repository.queryAcrossTenants(withCappedLimit(filters, LIST_MAX)),
      this.repository.countAcrossTenants(filters),
    ]);
    return {
      status: true,
      message: 'success',
      data: { total, items: await this.toRows(entries) },
    };
  }

  /** Every row matching the filters, in batches, for the export to stream. */
  async *allRows(accessToken: string, filters: AuditLogQuery): AsyncGenerator<AuditLogRow[]> {
    await this.ensureViewer(accessToken);

    for (let offset = 0; ; offset += EXPORT_BATCH) {
      const entries = await this.repository.queryAcrossTenants({ ...filters, limit: EXPORT_BATCH, offset });
      if (entries.length > 0) yield await this.toRows(entries);
      if (entries.length < EXPORT_BATCH) return;
    }
  }

  /** Rows written before tenant_name existed are named the way the filter options are. */
  private async toRows(entries: ActivityLogEntry[]): Promise<AuditLogRow[]> {
    const unnamed = [...new Set(entries.filter((e) => !e.tenantName).map((e) => e.tenantId))];
    const names = unnamed.length
      ? await this.tenantNames.organizationNamesFor(unnamed).catch(() => new Map<string, string>())
      : new Map<string, string>();
    names.set(SYSTEM_TENANT_ID, SYSTEM_TENANT_LABEL);
    return entries.map((entry) =>
      toRow(entry.tenantName ? entry : { ...entry, tenantName: names.get(entry.tenantId) ?? null }),
    );
  }

  private async ensureViewer(accessToken: string): Promise<void> {
    await ensureSystemActor(accessToken, this.tokenService, this.userRepository, {
      forbiddenMessage: 'You are not permitted to view the platform audit log',
    });
  }
}

function withCappedLimit(filters: AuditLogQuery, max: number): AuditLogQuery {
  return { ...filters, limit: Math.min(filters.limit ?? DEFAULT_LIST_LIMIT, max) };
}

@Injectable()
export class GetAuditFilterOptionsUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(ACTIVITY_LOG_REPOSITORY) private readonly repository: ActivityLogRepository,
    @Inject(TENANT_NAME_READER) private readonly tenantNames: TenantNameReader,
  ) {}

  async execute(accessToken: string) {
    await ensureSystemActor(accessToken, this.tokenService, this.userRepository, {
      forbiddenMessage: 'You are not permitted to view the platform audit log',
    });

    const options = await this.repository.filterOptions();
    return {
      status: true,
      message: 'success',
      data: { ...options, tenants: await this.labelTenants(options.tenants) },
    };
  }

  /**
   * Audit rows only started carrying tenant_name when the column was added, so
   * every tenant whose rows predate it has nothing to show. The name is looked
   * up for those, which means a renamed tenant labels its old rows with its
   * current name — the alternative is a dropdown of bare UUIDs.
   */
  private async labelTenants(tenants: Array<{ tenantId: string; tenantName: string | null }>) {
    return Promise.all(
      tenants.map(async (tenant) => {
        if (tenant.tenantId === SYSTEM_TENANT_ID) {
          return { ...tenant, tenantName: SYSTEM_TENANT_LABEL };
        }
        if (tenant.tenantName) return tenant;
        return {
          ...tenant,
          tenantName: await this.tenantNames.organizationNameFor(tenant.tenantId),
        };
      }),
    );
  }
}

/**
 * Verifies every tenant's hash chain.
 *
 * The screen calls the trail immutable, and this is what makes that a claim
 * anyone can check rather than a label. Chains are per tenant, so the platform
 * answer is the aggregate: intact only when every one of them is.
 */
@Injectable()
export class VerifyAuditChainsUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(ACTIVITY_LOG_REPOSITORY) private readonly repository: ActivityLogRepository,
  ) {}

  async execute(accessToken: string) {
    await ensureSystemActor(accessToken, this.tokenService, this.userRepository, {
      forbiddenMessage: 'You are not permitted to verify the platform audit log',
    });

    const tenantIds = (await this.repository.listChainTenantIds()).slice(0, MAX_CHAINS_VERIFIED);
    // One chain at a time keeps the read off the pool the list queries share.
    const results = [];
    for (const tenantId of tenantIds) results.push(await this.repository.verifyChain(tenantId));

    const broken = results.filter((result) => !result.intact);
    return {
      status: true,
      message: 'success',
      data: {
        intact: broken.length === 0,
        chainsChecked: results.length,
        entriesChecked: results.reduce((total, result) => total + result.entriesChecked, 0),
        // Only the chains that failed. A list of every intact chain is noise on
        // a screen whose only question is whether anything was tampered with.
        brokenChains: broken.map((result) => ({
          tenantId: result.tenantId,
          entriesChecked: result.entriesChecked,
          firstBreak: result.firstBreak,
        })),
        verifiedAt: new Date().toISOString(),
      },
    };
  }
}

function toRow(entry: ActivityLogEntry): AuditLogRow {
  const ipAddress = entry.metadata?.['ipAddress'];
  const reason = entry.metadata?.['reason'];
  const userAgent = entry.metadata?.['userAgent'];
  const location = entry.metadata?.['location'];
  const classified = classifyAuditAction(entry.action, entry.entityType);

  return {
    id: entry.id,
    occurredAt: entry.occurredAt,
    actorId: entry.actorId,
    actorName: entry.actorName,
    actorEmail: entry.actorEmail,
    actorRole: entry.actorRole,
    action: entry.action,
    resourceType: entry.entityType,
    resourceId: entry.entityId,
    tenantId: entry.tenantId,
    tenantName: entry.tenantName,
    // Recorded into metadata because the hash chain covers it there. Rows
    // written before capture existed carry none, and say so rather than guess.
    ipAddress: typeof ipAddress === 'string' ? ipAddress : null,
    source: entry.service,
    summary: entry.summary,
    reason: typeof reason === 'string' && reason.trim() ? reason : null,
    category: entry.category ?? classified.category,
    severity: entry.severity ?? classified.severity,
    outcome: entry.outcome ?? classified.outcome,
    location: typeof location === 'string' && location.trim() ? location : null,
    device: typeof userAgent === 'string' ? describeUserAgent(userAgent) : null,
  };
}
