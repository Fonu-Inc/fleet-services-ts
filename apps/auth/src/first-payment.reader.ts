import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';

/** Admin-onboarded tenants that have never paid for a licence; they buy one with their first device request. */
@Injectable()
export class FirstPaymentReader {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async awaitingFirstPayment(tenantId: string): Promise<boolean> {
    if (this.config.persistence.backend === 'in-memory') return false;
    const orm = await getAuthOrm(this.config.db);
    const [row] = await orm.em.fork().getConnection().execute<{ due: boolean }[]>(
      `select exists (
         select 1 from system_tenant_onboardings o
          where o.tenant_id = ? and o.organization_type in ('enterprise', 'owner_operator')
            and o.subscription_activated_at is null
            and not exists (select 1 from onboarding_applications a where a.tenant_id = o.tenant_id)
            and not exists (select 1 from tenant_licence_periods p where p.tenant_id = o.tenant_id and p.paid_at is not null)
            and not exists (select 1 from tenant_terminations t where t.tenant_id = o.tenant_id)
       ) as due`,
      [tenantId],
    );
    return Boolean(row?.due);
  }
}
