import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import {
  OrganizationNameTakenError,
  isUniqueViolation,
  registryKeyOf,
  type OrganizationNameHolder,
  type OrganizationNameRegistry,
} from '@auth/onboarding/domain/organization-name-registry';

export type SqlExecutor = (sql: string, params: unknown[]) => Promise<Array<Record<string, unknown>>>;

export const TENANT_CURRENT_NAMES_SQL = `
  select coalesce(
           nullif(btrim((select branding->>'organizationName' from auth_organization_settings where tenant_id = ?)), ''),
           (select company->>'companyName' from system_tenant_onboardings where tenant_id = ? order by created_at desc limit 1)
         ) as display_name,
         (select company_name from tenant_business_info where tenant_id = ?) as legal_name`;

export class SqlOrganizationNameRegistry implements OrganizationNameRegistry {
  constructor(private readonly execute: SqlExecutor) {}

  async claim(holder: OrganizationNameHolder, name: string | null | undefined): Promise<void> {
    const key = registryKeyOf(name);
    if (!key) return;
    let rows: Array<Record<string, unknown>>;
    try {
      rows = await this.execute(
        `insert into organization_names (name_key, holder_kind, holder_id, organization_name, created_at)
         values (?, ?, ?, ?, now())
         on conflict (name_key) do update set organization_name = excluded.organization_name
           where organization_names.holder_kind = excluded.holder_kind
             and organization_names.holder_id = excluded.holder_id
         returning name_key`,
        [key, holder.kind, holder.id, name!.trim()],
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new OrganizationNameTakenError();
      throw error;
    }
    if (rows.length === 0) throw new OrganizationNameTakenError();
  }

  async retainOnly(holder: OrganizationNameHolder, names: Array<string | null | undefined>): Promise<void> {
    const keep = [...new Set(names.map(registryKeyOf).filter(Boolean))];
    if (keep.length === 0) {
      await this.release(holder);
      return;
    }
    await this.execute(
      `delete from organization_names where holder_kind = ? and holder_id = ? and name_key not in (?)`,
      [holder.kind, holder.id, keep],
    );
  }

  async syncTenant(tenantId: string): Promise<void> {
    const [row] = await this.execute(TENANT_CURRENT_NAMES_SQL, [tenantId, tenantId, tenantId]);
    await this.retainOnly({ kind: 'tenant', id: tenantId }, [
      row?.display_name as string | null,
      row?.legal_name as string | null,
    ]);
  }

  async release(holder: OrganizationNameHolder): Promise<void> {
    await this.execute(`delete from organization_names where holder_kind = ? and holder_id = ?`, [holder.kind, holder.id]);
  }

  async transfer(from: OrganizationNameHolder, to: OrganizationNameHolder): Promise<void> {
    await this.execute(
      `update organization_names set holder_kind = ?, holder_id = ? where holder_kind = ? and holder_id = ?`,
      [to.kind, to.id, from.kind, from.id],
    );
  }
}

@Injectable()
export class MikroOrganizationNameRegistry extends SqlOrganizationNameRegistry {
  constructor(@Inject(AppConfigService) config: AppConfigService) {
    super(async (sql, params) => {
      const orm = await getAuthOrm(config.db);
      return orm.em.getConnection().execute(sql, params);
    });
  }
}
