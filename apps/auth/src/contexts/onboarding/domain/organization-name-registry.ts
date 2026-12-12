import { DuplicateIdentityError, organizationNameKey } from './identity-claims';

/** A live application before approval; the tenant it became afterwards. */
export type OrganizationNameHolder = { kind: 'application' | 'tenant'; id: string };

export const ORGANIZATION_NAME_TAKEN_MESSAGE = 'An organisation with this name already exists.';

export class OrganizationNameTakenError extends DuplicateIdentityError {
  constructor() {
    super(ORGANIZATION_NAME_TAKEN_MESSAGE, ['organization_name']);
    this.name = 'OrganizationNameTakenError';
  }
}

/**
 * One row per normalised organisation name across applications and tenants,
 * unique on the key, so two concurrent writers cannot both hold a name.
 */
export interface OrganizationNameRegistry {
  /** Reserves the name for the holder; refuses one somebody else holds. A blank name reserves nothing. */
  claim(holder: OrganizationNameHolder, name: string | null | undefined): Promise<void>;
  /** Drops the holder's reservations other than these names. */
  retainOnly(holder: OrganizationNameHolder, names: Array<string | null | undefined>): Promise<void>;
  /** Drops the tenant's reservations no current name of it still uses. */
  syncTenant(tenantId: string): Promise<void>;
  release(holder: OrganizationNameHolder): Promise<void>;
  transfer(from: OrganizationNameHolder, to: OrganizationNameHolder): Promise<void>;
}

export const ORGANIZATION_NAME_REGISTRY = Symbol('ORGANIZATION_NAME_REGISTRY');

export function registryKeyOf(name: string | null | undefined): string {
  return name ? organizationNameKey(name) : '';
}

export function sameOrganizationName(a: string | null | undefined, b: string | null | undefined): boolean {
  return registryKeyOf(a) === registryKeyOf(b);
}

export function applicationNameHolder(application: { id: string; tenantId: string | null }): OrganizationNameHolder {
  return application.tenantId
    ? { kind: 'tenant', id: application.tenantId }
    : { kind: 'application', id: application.id };
}

export function isUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === '23505' || (error as { name?: unknown } | null)?.name === 'UniqueConstraintViolationException';
}
