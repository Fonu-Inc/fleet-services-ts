import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ACCESS_CHANGED_SUBJECT,
  JOBS_AND_DRIVERS_PERMISSIONS,
  permissionsSwitchedOff,
  hasNoTenantAccess,
  portalOfPermission,
  predefinedRole,
  type PermissionKey,
} from '@shared/access';
import { EVENT_BUS, type EventBus } from '@shared/eventbus';
import { OWNER_OPERATOR_ORGANISATION_TYPE, Role } from '@shared/rbac';
import { SYSTEM_TENANT_ID, portalFor, type Portal } from '@shared/identity';
import type { StoredUser, UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { TENANT_ROLE_REPOSITORY, type TenantRoleRepository } from './tenant-role.repository';
import { PERMISSION_REMOVAL_REPOSITORY, type PermissionRemovalRepository } from './permission-removal.repository';
import { TENANT_ONBOARDING_REPOSITORY, type TenantOnboardingRepository } from './tenant-onboarding.repository';
import { FeatureFlagsService } from './feature-flags.service';

export type ResolvedAccess = {
  userId: string;
  tenantId: string;
  portal: Portal;
  /** False for a disabled or deleted account, or one with no access: refused on its next request, everywhere. */
  active: boolean;
  permissions: PermissionKey[];
  /**
   * The kind of organisation the tenant is (owner_operator or enterprise; any
   * other stored type grants nothing), null for the system tenant or when unknown.
   * The same role means different things in different kinds of organisation, so
   * the services that limit a role to its own records need this.
   */
  organizationType: string | null;
  /** See hasNoTenantAccess, or the account type switched off: holds no permissions and is refused on every route whatever the enforcement mode. */
  noAccess: boolean;
  /** The user's account type is switched off: their session is over, so routes answer 401 and the portal signs out. */
  accountTypeClosed: boolean;
  /** Feature keys on for the organisation. */
  features: string[];
};

const CACHE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 10_000;

/** What a user may do right now, read from the account rather than from their token. */
@Injectable()
export class AccessResolver {
  private readonly cache = new Map<string, { access: ResolvedAccess | null; expiresAt: number }>();
  private readonly inFlight = new Map<string, Promise<ResolvedAccess | null>>();

  constructor(
    @Inject(TENANT_ROLE_REPOSITORY) private readonly roles: TenantRoleRepository,
    @Inject(PERMISSION_REMOVAL_REPOSITORY) private readonly removals: PermissionRemovalRepository,
    @Optional()
    @Inject(TENANT_ONBOARDING_REPOSITORY)
    private readonly onboarding?: TenantOnboardingRepository,
    @Optional()
    @Inject(FeatureFlagsService)
    private readonly flags?: FeatureFlagsService,
  ) {
    this.flags?.onChange(() => this.forgetAll());
  }

  async resolve(userRepository: Pick<UserRepository, 'findById'>, userId: string): Promise<ResolvedAccess | null> {
    const cached = this.cache.get(userId);
    if (cached && Date.now() < cached.expiresAt) return cached.access;
    const pending = this.inFlight.get(userId);
    if (pending) return pending;
    const run: Promise<ResolvedAccess | null> = this.load(userRepository, userId)
      .then((entry) => {
        // forget() during the lookup drops the in-flight entry: the answer is returned but not cached.
        if (this.inFlight.get(userId) === run) this.store(userId, entry);
        return entry.access;
      })
      .finally(() => {
        if (this.inFlight.get(userId) === run) this.inFlight.delete(userId);
      });
    this.inFlight.set(userId, run);
    return run;
  }

  private async load(
    userRepository: Pick<UserRepository, 'findById'>,
    userId: string,
  ): Promise<{ access: ResolvedAccess | null; expiresAt: number }> {
    const now = Date.now();
    const user = await userRepository.findById(userId);
    let expiresAt = now + CACHE_TTL_MS;
    let access: ResolvedAccess | null = null;
    if (user) {
      const [removals, organisation, permissions] = await Promise.all([
        this.removals.activeForTenant(user.tenantId),
        this.organisationOf(user.tenantId),
        this.permissionsOf(user),
      ]);
      const { organizationType, planCode } = organisation;
      const features = await this.featuresOf(user.tenantId, organizationType, planCode);
      const removed = new Set(removals.filter((r) => r.effectiveAt.getTime() <= now).map((r) => r.permission));
      // A removal applies on the first request at its effective time, so a
      // cached answer never outlives the next one due.
      for (const r of removals) {
        if (r.effectiveAt.getTime() > now) expiresAt = Math.min(expiresAt, r.effectiveAt.getTime());
      }
      if (this.flags && user.tenantId !== SYSTEM_TENANT_ID) {
        for (const p of permissionsSwitchedOff(await this.flags.flags(), new Set(features), organizationType)) removed.add(p);
      }
      const accountTypeOff = this.flags && user.tenantId !== SYSTEM_TENANT_ID
        ? !(await this.flags.accountTypeOpen(organizationType))
        : false;
      access = toAccess(
        user,
        withOrganizationGrants(user, permissions, organizationType).filter((p) => !removed.has(p)),
        organizationType,
        features,
        accountTypeOff,
      );
    }
    return { access, expiresAt };
  }

  private store(userId: string, entry: { access: ResolvedAccess | null; expiresAt: number }): void {
    if (this.cache.size >= MAX_CACHE_ENTRIES && !this.cache.has(userId)) {
      this.cache.delete(this.cache.keys().next().value as string);
    }
    this.cache.set(userId, entry);
  }

  /**
   * A custom role replaces the predefined role's permissions. Either way a
   * role only counts inside the portal it belongs to: a system role held
   * inside a tenant is worth nothing.
   */
  private async permissionsOf(user: StoredUser): Promise<PermissionKey[]> {
    const portal = portalFor(user);
    if (user.customRoleId) {
      const custom = await this.roles.findById(user.tenantId, user.customRoleId);
      return (custom?.permissions ?? []).filter((p) => portalOfPermission(p) === portal);
    }
    const bundle = predefinedRole(user.role);
    return bundle && bundle.portal === portal ? [...bundle.permissions] : [];
  }

  /** No record is null; a failed lookup throws so the request is refused rather than resolved as unrestricted. */
  private async organisationOf(tenantId: string): Promise<{ organizationType: string | null; planCode: string | null }> {
    if (!this.onboarding) return { organizationType: null, planCode: null };
    const record = await this.onboarding.findByTenantId(tenantId);
    return { organizationType: record?.organizationType ?? null, planCode: record?.subscription?.planCode || null };
  }

  private async featuresOf(tenantId: string, organizationType: string | null, planCode: string | null): Promise<string[]> {
    return this.flags ? this.flags.featuresFor(tenantId, organizationType, planCode) : [];
  }

  forget(userId: string): void {
    this.cache.delete(userId);
    this.inFlight.delete(userId);
  }

  forgetAll(): void {
    this.cache.clear();
    this.inFlight.clear();
  }
}

/**
 * Extra permissions the standard staff roles get inside an owner operator's
 * organisation only: buying M2M bundles (operations manager) and raising and
 * following support tickets. Enterprise staff keep the predefined set, and a
 * custom role keeps exactly what it grants.
 */
const OWNER_OPERATOR_STAFF_GRANTS: Partial<Record<string, PermissionKey[]>> = {
  [Role.OPERATIONS_MANAGER]: ['tenant.bundles.manage', 'tenant.support.read', 'tenant.support.manage'],
  [Role.DISPATCHER]: ['tenant.support.read', 'tenant.support.manage'],
  [Role.FINANCE_VIEWER]: ['tenant.support.read', 'tenant.support.manage'],
};

/** An owner operator's organisation has no jobs and no drivers, whoever in it is asking. */
export function withOrganizationGrants(
  user: Pick<StoredUser, 'role' | 'customRoleId'>,
  permissions: PermissionKey[],
  organizationType: string | null,
): PermissionKey[] {
  if (hasNoTenantAccess(user.role, organizationType)) return [];
  if (organizationType !== OWNER_OPERATOR_ORGANISATION_TYPE) return permissions;
  const extra = user.customRoleId ? [] : OWNER_OPERATOR_STAFF_GRANTS[user.role] ?? [];
  return [...new Set([...permissions, ...extra])].filter((p) => !JOBS_AND_DRIVERS_PERMISSIONS.includes(p));
}

function toAccess(
  user: StoredUser,
  permissions: PermissionKey[],
  organizationType: string | null,
  features: string[],
  accountTypeOff: boolean,
): ResolvedAccess {
  const noAccess = hasNoTenantAccess(user.role, organizationType) || (accountTypeOff && portalFor(user) === 'tenant');
  return {
    features: noAccess ? [] : features,
    organizationType,
    userId: user.id,
    tenantId: user.tenantId,
    portal: portalFor(user),
    active: (user.accountStatus ?? 'enabled') === 'enabled' && !noAccess,
    permissions: noAccess ? [] : permissions,
    noAccess,
    accountTypeClosed: accountTypeOff && portalFor(user) === 'tenant',
  };
}

/** Tells this service and every other one that a user's access changed. */
@Injectable()
export class AccessChangeNotifier {
  private readonly logger = new Logger(AccessChangeNotifier.name);

  constructor(
    @Inject(AccessResolver) private readonly resolver: AccessResolver,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
  ) {}

  changed(userId: string): void {
    this.resolver.forget(userId);
    this.bus
      .publish(ACCESS_CHANGED_SUBJECT, {
        id: randomUUID(),
        type: 'access.changed',
        version: 1,
        occurred_at: new Date().toISOString(),
        tenant_id: SYSTEM_TENANT_ID,
        data: { userId },
      })
      .catch((error: Error) => this.logger.warn(`access_changed_publish_failed:${userId}:${error.message}`));
  }
}
