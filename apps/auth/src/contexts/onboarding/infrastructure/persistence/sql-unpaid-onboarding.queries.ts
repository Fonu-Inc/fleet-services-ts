import type { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';

export type UnpaidCandidate = { id: string; opened_at: Date; reminder_sent_at: Date | null };

/** Money received in any form keeps the account: paid, under review, mismatched or later refunded. */
const MONEY_RECEIVED = `(p.paid_at is not null or p.status in ('paid', 'mismatch', 'requires_review', 'refunded')
  or (p.status = 'pending' and p.created_at > now() - interval '1 hour'))`;

const UNPAID_SQL = `
  select a.id, coalesce(a.payment_notified_at, a.reviewed_at, a.updated_at) as opened_at, a.unpaid_reminder_sent_at as reminder_sent_at
  from onboarding_applications a
  where a.status = 'approved' and a.stage = 'payment' and a.tenant_id is not null
    and not exists (
      select 1 from onboarding_payments p
      where p.application_id = a.id and ${MONEY_RECEIVED}
    )
    and not exists (
      select 1 from device_stock_waitlist w
      where (w.application_id = a.id or w.tenant_id = a.tenant_id) and w.opted_out_at is null
    )
    and not exists (
      select 1 from device_stock_waitlist w join device_stock_offers o on o.request_id = w.id
      where (w.application_id = a.id or w.tenant_id = a.tenant_id) and o.state = 'paid'
    )
  order by opened_at asc
  limit ?`;

/** The unpaid-onboarding sweep's reads and writes that no repository port covers. */
export class SqlUnpaidOnboardingQueries {
  constructor(private readonly config: AppConfigService) {}

  async candidates(limit: number): Promise<UnpaidCandidate[]> {
    return (await this.connection()).execute<UnpaidCandidate[]>(UNPAID_SQL, [limit]);
  }

  async markReminderSent(applicationId: string, now: Date): Promise<void> {
    await (await this.connection()).execute(
      'update onboarding_applications set unpaid_reminder_sent_at = ? where id = ?',
      [now, applicationId],
    );
  }

  async stillUnpaid(applicationId: string): Promise<boolean> {
    const rows = await (await this.connection()).execute<{ id: string }[]>(
      `select p.id from onboarding_payments p where p.application_id = ? and ${MONEY_RECEIVED} limit 1`,
      [applicationId],
    );
    return rows.length === 0;
  }

  async deleteTenantTrials(tenantId: string): Promise<void> {
    await (await this.connection()).execute('delete from tenant_trials where tenant_id = ?', [tenantId]);
  }

  private async connection() {
    return (await getAuthOrm(this.config.db)).em.getConnection();
  }
}
