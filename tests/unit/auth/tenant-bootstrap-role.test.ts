import { describe, expect, it } from 'vitest';
import { Role } from '@shared/rbac';
import {
  ORG_TYPE_TO_BOOTSTRAP_ROLE,
  TENANT_ORGANIZATION_TYPES,
} from '../../../apps/auth/src/tenant-onboarding.repository';

describe('tenant bootstrap role', () => {
  it('never bootstraps a customer organisation into the internal system role', () => {
    const internalRoles = [Role.PLATFORM_ADMIN, Role.SUPER_ADMIN, Role.SYSTEM_ADMIN];

    for (const role of Object.values(ORG_TYPE_TO_BOOTSTRAP_ROLE)) {
      expect(internalRoles).not.toContain(role);
    }
  });

  it('knows only enterprise and owner operator organisations', () => {
    expect([...TENANT_ORGANIZATION_TYPES]).toEqual(['enterprise', 'owner_operator']);
  });

  it('covers every organisation type', () => {
    for (const organizationType of TENANT_ORGANIZATION_TYPES) {
      expect(ORG_TYPE_TO_BOOTSTRAP_ROLE[organizationType]).toBeTruthy();
    }
  });

  it('gives each organisation its own admin role', () => {
    expect(ORG_TYPE_TO_BOOTSTRAP_ROLE.enterprise).toBe(Role.ENTERPRISE_ADMIN);
    expect(ORG_TYPE_TO_BOOTSTRAP_ROLE.owner_operator).toBe(Role.OWNER_OPERATOR);
  });
});
