import { Inject, Injectable } from '@nestjs/common';
import {
  ACTIVITY_LOG_REPOSITORY,
  type ActivityLogRepository,
} from './activity-log.repository';
import { TOKEN_SERVICE, USER_REPOSITORY } from './contexts/auth/session';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { FleetFactsService } from './fleet-facts.service';
import { SystemTenantNotFoundError } from './get-system-tenant.use-case';
import { ListSystemTenantsUseCase } from './list-system-tenants.use-case';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
} from '@auth/onboarding';
import {
  PLAN_ENTITLEMENTS_REPOSITORY,
  type PlanEntitlementsRepository,
} from './plan-entitlements.repository';
import { UNLIMITED } from './plan-entitlements';
import { SIM_REPOSITORY, type SimRepository } from '@auth/sims/domain/sim.repository';
import { ensureSystemActor } from './system-authz';
import { GetOnboardingApplicationDocumentLinkUseCase } from '@auth/onboarding/application/use-cases/review-onboarding-application.use-cases';

/** The Audit Log tab shows the ten most recent entries and nothing more. */
const TENANT_AUDIT_LIMIT = 10;

export const TENANT_RESOURCE_TABS = ['vehicles', 'drivers', 'devices', 'sims'] as const;
export type TenantResourceTab = (typeof TENANT_RESOURCE_TABS)[number];

export function isTenantResourceTab(value: string): value is TenantResourceTab {
  return (TENANT_RESOURCE_TABS as readonly string[]).includes(value);
}

/**
 * The resource tabs in the tenant drawer.
 *
 * Vehicles, drivers and devices belong to fleet and are fetched from it. SIMs
 * belong here. All four report the same shape so the drawer renders one
 * component four times.
 */
@Injectable()
export class GetTenantResourceUseCase {
  constructor(
    @Inject(FleetFactsService) private readonly fleet: FleetFactsService,
    @Inject(SIM_REPOSITORY) private readonly sims: SimRepository,
    @Inject(PLAN_ENTITLEMENTS_REPOSITORY)
    private readonly entitlements: PlanEntitlementsRepository,
    @Inject(ListSystemTenantsUseCase)
    private readonly tenants: ListSystemTenantsUseCase,
  ) {}

  async execute(accessToken: string, tenantId: string, tab: TenantResourceTab, planCode: string | null) {
    // Without this a mistyped id answers exactly like a real tenant whose
    // fleet service is down, and the drawer cannot tell the two apart. It also
    // keeps back-office staff to the customers they look after.
    const tenant = (await this.tenants.listVisible(accessToken, {})).find((row) => row.id === tenantId);
    if (!tenant) throw new SystemTenantNotFoundError();

    // The caller should not have to know the tenant's plan to get its limit;
    // the query parameter stays as an override.
    const limit = planCode && planCode !== tenant.planCode
      ? await this.quotaFor(planCode, tab)
      : tenant.quotas[tab];
    const resource = tab === 'sims' ? await this.tenantSims(tenantId) : await this.fleet.tenantResource(tenantId, tab);

    if (!resource) {
      // Unreachable is not the same as empty, and a review screen must not
      // show a tenant as having no vehicles because a service was down.
      return {
        status: true,
        message: 'success',
        data: { available: false, total: 0, used: 0, limit, items: [] },
      };
    }

    return {
      status: true,
      message: 'success',
      data: {
        available: true,
        total: resource.total,
        used: resource.total,
        limit,
        items: resource.items,
      },
    };
  }

  private async tenantSims(tenantId: string) {
    const { items, total } = await this.sims.findAll({ tenantId });
    return {
      total,
      items: items.slice(0, 25).map((sim) => ({
        simId: sim.id,
        msisdn: sim.msisdn,
        carrier: sim.carrier,
        iccid: sim.iccid,
        status: sim.status,
        suspensionCause: sim.suspensionCause ?? null,
        suspensionReason: sim.suspensionReason,
      })),
    };
  }

  /** Null is unlimited, which a client must not render as a full bar. */
  private async quotaFor(planCode: string | null, tab: TenantResourceTab): Promise<number | null> {
    if (!planCode) return null;

    const entitlements = await this.entitlements.findByPlanCode(planCode).catch(() => null);
    const quota = entitlements?.quotas?.[tab];
    if (quota === undefined || quota === UNLIMITED) return null;
    return typeof quota === 'number' ? quota : null;
  }
}

/**
 * The Documents tab: what the tenant submitted at onboarding.
 *
 * Read from the onboarding application rather than a tenant document store,
 * because that is where they were uploaded and where they stayed — the
 * application's documents carry the tenant id once it is approved.
 */
@Injectable()
export class GetTenantDocumentsUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(ListSystemTenantsUseCase)
    private readonly tenants: ListSystemTenantsUseCase,
    @Inject(GetOnboardingApplicationDocumentLinkUseCase)
    private readonly links: GetOnboardingApplicationDocumentLinkUseCase,
  ) {}

  async execute(accessToken: string, tenantId: string) {
    await this.requireVisible(accessToken, tenantId);

    const documents = await this.applications.findDocumentsByTenantId(tenantId);
    return {
      status: true,
      message: 'success',
      data: {
        total: documents.length,
        items: documents.map((document) => ({
          documentId: document.id,
          // Opened through the onboarding application's document link endpoint.
          applicationId: document.applicationId,
          documentType: document.documentType,
          documentName: document.documentName,
          fileSize: document.fileSize,
          mimeType: document.mimeType,
          status: document.status,
          uploadedAt: document.createdAt.toISOString(),
        })),
      },
    };
  }

  /** A fresh link to one of the tenant's documents, for callers who see the tenant but not the review queue. */
  async link(accessToken: string, tenantId: string, documentId: string) {
    await this.requireVisible(accessToken, tenantId);
    const document = await this.applications.findDocumentById(documentId);
    if (!document || document.tenantId !== tenantId) throw new TenantDocumentNotFoundError();
    return this.links.linkFor(document);
  }

  private async requireVisible(accessToken: string, tenantId: string) {
    const tenants = await this.tenants.listVisible(accessToken, {});
    if (!tenants.some((row) => row.id === tenantId)) throw new SystemTenantNotFoundError();
  }
}

export class TenantDocumentNotFoundError extends Error {
  constructor() {
    super('Document not found');
  }
}

@Injectable()
export class GetTenantAuditLogUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(ACTIVITY_LOG_REPOSITORY) private readonly activity: ActivityLogRepository,
  ) {}

  async execute(accessToken: string, tenantId: string) {
    await ensureSystemActor(accessToken, this.tokenService, this.users, {
      forbiddenMessage: 'You are not permitted to view tenant activity',
    });

    const entries = await this.activity.query(tenantId, { limit: TENANT_AUDIT_LIMIT });
    return {
      status: true,
      message: 'success',
      data: {
        total: entries.length,
        items: entries.map((entry) => ({
          id: entry.id,
          action: entry.action,
          summary: entry.summary,
          actorName: entry.actorName,
          actorEmail: entry.actorEmail,
          // Recorded at write time by the audit classification; null on older rows.
          severity: (entry as { severity?: string }).severity ?? null,
          occurredAt: entry.occurredAt,
        })),
      },
    };
  }
}
