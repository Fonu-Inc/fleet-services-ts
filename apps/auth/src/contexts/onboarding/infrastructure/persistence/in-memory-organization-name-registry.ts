
import {
  OrganizationNameTakenError,
  registryKeyOf,
  type OrganizationNameHolder,
  type OrganizationNameRegistry,
} from '@auth/onboarding/domain/organization-name-registry';

const holderKey = (holder: OrganizationNameHolder) => `${holder.kind}:${holder.id}`;

export class InMemoryOrganizationNameRegistry implements OrganizationNameRegistry {
  private readonly holders = new Map<string, string>();

  constructor(private readonly tenantNames?: (tenantId: string) => Promise<Array<string | null>>) {}

  async claim(holder: OrganizationNameHolder, name: string | null | undefined): Promise<void> {
    const key = registryKeyOf(name);
    if (!key) return;
    const current = this.holders.get(key);
    if (current !== undefined && current !== holderKey(holder)) throw new OrganizationNameTakenError();
    this.holders.set(key, holderKey(holder));
  }

  async retainOnly(holder: OrganizationNameHolder, names: Array<string | null | undefined>): Promise<void> {
    const keep = new Set(names.map(registryKeyOf));
    for (const [key, owner] of this.holders) {
      if (owner === holderKey(holder) && !keep.has(key)) this.holders.delete(key);
    }
  }

  async syncTenant(tenantId: string): Promise<void> {
    if (!this.tenantNames) return;
    await this.retainOnly({ kind: 'tenant', id: tenantId }, await this.tenantNames(tenantId));
  }

  async release(holder: OrganizationNameHolder): Promise<void> {
    await this.retainOnly(holder, []);
  }

  async transfer(from: OrganizationNameHolder, to: OrganizationNameHolder): Promise<void> {
    for (const [key, owner] of this.holders) {
      if (owner === holderKey(from)) this.holders.set(key, holderKey(to));
    }
  }
}
