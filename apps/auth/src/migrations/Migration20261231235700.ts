import { Migration } from '@mikro-orm/migrations';

/** When the payment behind each licence period was received. */
export class Migration20261231235700 extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "tenant_licence_periods" add column if not exists "paid_at" timestamptz null');

    this.addSql(`update tenant_licence_periods t set paid_at = (
        select max(p.paid_at)
          from billing_invoices i
          join billing_invoice_lines l on l.invoice_id = i.id and l.kind = 'plan' and not l.is_renewal
          join onboarding_payments p on p.status = 'paid'
            and (p.invoice_id = i.id or (i.quotation_id is not null and p.quotation_id = i.quotation_id))
         where i.application_id = t.application_id)
      where t.paid_at is null and t.origin in ('purchase', 'backfill')`);

    this.addSql(`update tenant_licence_periods t set paid_at = (
        select max(p.paid_at) from onboarding_payments p
         where p.status = 'paid' and p.application_id = t.application_id)
      where t.paid_at is null and t.origin in ('purchase', 'backfill')`);

    this.addSql(`update tenant_licence_periods t set paid_at = (
        select max(p.paid_at)
          from onboarding_payments p
         where p.status = 'paid' and p.invoice_id = (
           select prev.renewal_invoice_id from tenant_licence_periods prev
            where prev.tenant_id = t.tenant_id and prev.status = 'renewed' and prev.period_end < t.period_end
            order by prev.period_end desc limit 1))
      where t.paid_at is null and t.origin = 'renewal'`);
  }

  override async down(): Promise<void> {
    this.addSql('alter table "tenant_licence_periods" drop column if exists "paid_at"');
  }
}
