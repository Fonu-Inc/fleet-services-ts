import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { LICENCE_GRACE_DAYS } from '@auth/onboarding/domain/subscription-lifecycle';

export type IngestLicences = { unlicensedTenants: string[]; installingImeis: string[] };

/** Customer tenants without a paid licence in date (grace included), and the devices still being fitted for them. */
@Injectable()
export class IngestLicenceReader {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async read(today: string): Promise<IngestLicences> {
    if (this.config.persistence.backend === 'in-memory') return { unlicensedTenants: [], installingImeis: [] };
    const conn = (await getAuthOrm(this.config.db)).em.fork().getConnection();
    const tenants = await conn.execute<{ tenant_id: string }[]>(
      `select c.tenant_id::text as tenant_id from (
         select tenant_id from system_tenant_onboardings where organization_type in ('enterprise', 'owner_operator')
         union select tenant_id from onboarding_applications where tenant_id is not null
       ) c
       where not exists (
         select 1 from tenant_licence_periods p
          where p.tenant_id = c.tenant_id and p.paid_at is not null
            and p.status in ('active', 'ended', 'renewed') and p.period_end + ?::int >= ?::date)`,
      [LICENCE_GRACE_DAYS + 1, today],
    );
    const unlicensedTenants = tenants.map((row) => row.tenant_id);
    if (unlicensedTenants.length === 0) return { unlicensedTenants, installingImeis: [] };
    const [fleet] = await conn.execute<{ present: boolean }[]>("select to_regclass('fleet_devices') is not null as present");
    if (!fleet?.present) return { unlicensedTenants, installingImeis: [] };
    const devices = await conn.execute<{ imei: string }[]>(
      `select distinct d.imei from installation_orders o
         join installation_device_assignments a on a.order_id = o.id
         join fleet_devices d on d.id::text = a.fleet_device_id::text
        where o.status not in ('completed', 'cancelled') and d.imei is not null
          and o.tenant_id::text in (select jsonb_array_elements_text(?::jsonb))`,
      [JSON.stringify(unlicensedTenants)],
    );
    return { unlicensedTenants, installingImeis: devices.map((row) => row.imei) };
  }
}
