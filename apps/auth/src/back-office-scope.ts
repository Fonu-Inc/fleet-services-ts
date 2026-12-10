import { Inject, Injectable } from '@nestjs/common';
import { Role } from '@shared/rbac';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import {
  SUPPORT_PARTNER_ASSIGNMENT_REPOSITORY,
  type SupportPartnerAssignmentRepository,
} from './support-partner-assignment.repository';

/** Which customers an admin-portal caller may see. */
export type TenantScope =
  | { kind: 'all' }
  | { kind: 'enterprise' }
  | { kind: 'assigned'; tenantIds: ReadonlySet<string> };

/** Staff who run support-partner assignments. */
export const SUPPORT_PARTNER_MANAGER_ROLES = new Set<string>([Role.SUPER_ADMIN, Role.SYSTEM_ADMIN, Role.ORDER_MANAGER]);

const ENTERPRISE_TYPES = ['enterprise', 'fleet_provider', 'aggregator'];

/** Back-office scope is enterprise customers only: never an owner-operator organisation, never an untyped account. */
export function isEnterpriseCustomer(organizationTypes: readonly (string | null | undefined)[]): boolean {
  const types = organizationTypes.filter(Boolean).map((t) => t!.toLowerCase());
  return !types.includes('owner_operator') && types.some((t) => ENTERPRISE_TYPES.includes(t));
}

export function inScope(scope: TenantScope, tenant: { id: string; organizationTypes: readonly string[] }): boolean {
  if (scope.kind === 'all') return true;
  if (!isEnterpriseCustomer(tenant.organizationTypes)) return false;
  return scope.kind === 'enterprise' || scope.tenantIds.has(tenant.id);
}

@Injectable()
export class BackOfficeScope {
  constructor(
    @Inject(SUPPORT_PARTNER_ASSIGNMENT_REPOSITORY) private readonly assignments: SupportPartnerAssignmentRepository,
  ) {}

  /** Null for anyone outside the admin portal's customer views. */
  async of(actor: { id: string; role: string; tenantId: string }): Promise<TenantScope | null> {
    if (actor.tenantId !== SYSTEM_TENANT_ID) return null;
    if (actor.role === Role.SUPER_ADMIN || actor.role === Role.SYSTEM_ADMIN) return { kind: 'all' };
    if (actor.role === Role.ORDER_MANAGER) return { kind: 'enterprise' };
    if (actor.role === Role.CUSTOMER_SUPPORT_PARTNER) {
      return { kind: 'assigned', tenantIds: new Set(await this.assignments.tenantsOf(actor.id)) };
    }
    return null;
  }
}
