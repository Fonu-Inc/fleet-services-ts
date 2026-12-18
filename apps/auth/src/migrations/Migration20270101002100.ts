import { Migration } from '@mikro-orm/migrations';

const LATEST_OWNER_OPERATOR_NAME = `select distinct on (a."tenant_id") a."tenant_id", btrim(a."contact_full_name") as name
  from "onboarding_applications" a
  where a."tenant_id" is not null and a."applicant_type" = 'owner_operator'
    and btrim(coalesce(a."contact_full_name", '')) <> ''
  order by a."tenant_id", a."created_at" desc`;

/** Owner operator accounts still on the "Owner Operator" placeholder take the applicant's name, matched by tenant. */
export class Migration20270101002100 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`update "auth_users" u
      set "profile" = jsonb_set(coalesce(u."profile", '{}'::jsonb), '{fullName}', to_jsonb(app.name))
      from (${LATEST_OWNER_OPERATOR_NAME}) app
      where app."tenant_id" = u."tenant_id"::text
        and lower(btrim(coalesce(u."profile"->>'fullName', ''))) in ('owner operator', '');`);
    this.addSql(`update "auth_organization_settings" s
      set "branding" = jsonb_set(coalesce(s."branding", '{}'::jsonb), '{organizationName}', to_jsonb(app.name))
      from (${LATEST_OWNER_OPERATOR_NAME}) app
      where app."tenant_id" = s."tenant_id"::text
        and lower(btrim(coalesce(s."branding"->>'organizationName', ''))) in ('owner operator', '');`);
    this.addSql(`update "system_tenant_onboardings" o
      set "company" = jsonb_set(coalesce(o."company", '{}'::jsonb), '{companyName}', to_jsonb(app.name))
      from (${LATEST_OWNER_OPERATOR_NAME}) app
      where app."tenant_id" = o."tenant_id"::text
        and lower(btrim(coalesce(o."company"->>'companyName', ''))) in ('owner operator', '');`);
  }

  override async down(): Promise<void> {}
}
