import { Inject, Injectable } from '@nestjs/common';
import { Role } from '@shared/rbac';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { ForbiddenError, TOKEN_SERVICE, USER_REPOSITORY } from './contexts/auth/session';
import { resolveActorUser } from './contexts/auth/session/application/use-cases/support/resolve-actor-user';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { StoredUser, UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { isEnterpriseCustomer, SUPPORT_PARTNER_MANAGER_ROLES } from './back-office-scope';
import {
  SUPPORT_PARTNER_ASSIGNMENT_REPOSITORY,
  type SupportPartnerAssignmentRepository,
} from './support-partner-assignment.repository';
import { TenantOrganizationTypeReader } from './tenant-organization-type.reader';

export class SupportPartnerNotFoundError extends Error {
  constructor() {
    super('Support partner not found');
  }
}

export class NotEnterpriseCustomerError extends Error {
  constructor(tenantId: string) {
    super(`Tenant ${tenantId} is not an enterprise customer; only enterprise customers have a support partner`);
  }
}

const isPartner = (user: StoredUser | null): user is StoredUser =>
  !!user && user.tenantId === SYSTEM_TENANT_ID && user.role === Role.CUSTOMER_SUPPORT_PARTNER;

const nameOf = (user: StoredUser) => user.profile?.fullName?.trim() || user.email;

@Injectable()
export class SupportPartnersUseCases {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(SUPPORT_PARTNER_ASSIGNMENT_REPOSITORY) private readonly assignments: SupportPartnerAssignmentRepository,
    @Inject(TenantOrganizationTypeReader) private readonly organizationTypes: TenantOrganizationTypeReader,
  ) {}

  async list(accessToken: string) {
    await this.manager(accessToken);
    const [partners, assignments] = await Promise.all([
      this.users.findByRoles([Role.CUSTOMER_SUPPORT_PARTNER]),
      this.assignments.findAll(),
    ]);
    const counts = new Map<string, number>();
    for (const row of assignments) counts.set(row.partnerUserId, (counts.get(row.partnerUserId) ?? 0) + 1);
    const items = partners.filter(isPartner).map((user) => ({
      id: user.id,
      name: nameOf(user),
      email: user.email,
      accountStatus: user.accountStatus ?? 'enabled',
      tenantCount: counts.get(user.id) ?? 0,
    }));
    return { items, total: items.length };
  }

  async assignTenant(accessToken: string, tenantId: string, partnerId: string | null) {
    const actor = await this.manager(accessToken);
    await this.requireEnterprise(tenantId);
    if (partnerId) await this.requireActivePartner(partnerId);
    await this.assignments.assign(tenantId, partnerId, actor.id);
    return { tenantId, partnerId };
  }

  /** A support partner may read their own list; anyone else outside the managers gets not-found. */
  async tenantsOf(accessToken: string, partnerId: string) {
    const actor = await resolveActorUser(accessToken, this.tokens, this.users);
    const own = actor.id === partnerId && isPartner(actor as StoredUser);
    if (!own) {
      this.assertManager(actor);
      if (!isPartner(await this.users.findById(partnerId))) throw new SupportPartnerNotFoundError();
    }
    return { partnerId, tenantIds: await this.assignments.tenantsOf(partnerId) };
  }

  async setTenants(accessToken: string, partnerId: string, tenantIds: string[]) {
    const actor = await this.manager(accessToken);
    await this.requireActivePartner(partnerId);
    const unique = [...new Set(tenantIds)];
    for (const tenantId of unique) await this.requireEnterprise(tenantId);
    await this.assignments.replaceTenants(partnerId, unique, actor.id);
    return { partnerId, tenantIds: unique };
  }

  private async manager(accessToken: string) {
    const actor = await resolveActorUser(accessToken, this.tokens, this.users);
    this.assertManager(actor);
    return actor;
  }

  private assertManager(actor: { role: string; tenantId: string }) {
    if (actor.tenantId !== SYSTEM_TENANT_ID || !SUPPORT_PARTNER_MANAGER_ROLES.has(actor.role)) {
      throw new ForbiddenError('You are not permitted to manage support partners');
    }
  }

  private async requireActivePartner(partnerId: string) {
    const partner = await this.users.findById(partnerId);
    if (!isPartner(partner) || partner.accountStatus === 'disabled') throw new SupportPartnerNotFoundError();
  }

  private async requireEnterprise(tenantId: string) {
    if (!isEnterpriseCustomer([await this.organizationTypes.of(tenantId)])) throw new NotEnterpriseCustomerError(tenantId);
  }
}
