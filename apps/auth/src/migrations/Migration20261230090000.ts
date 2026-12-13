import { Migration } from '@mikro-orm/migrations';

/** Applicants who set their password before the onboarding phone was copied to their profile. */
export class Migration20261230090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      update "auth_users" u
      set "profile" = jsonb_set(coalesce(u."profile", '{}'::jsonb), '{phoneNumber}', to_jsonb(a."organization_phone"))
      from (
        select distinct on ("tenant_id") "tenant_id", "business_email", "organization_phone"
        from "onboarding_applications"
        where "tenant_id" is not null
        order by "tenant_id", "created_at" desc
      ) a
      where a."tenant_id" = u."tenant_id"
        and lower(a."business_email") = lower(u."email")
        and coalesce(trim(a."organization_phone"), '') <> ''
        and coalesce(u."profile"->>'phoneNumber', '') = '';
    `);
  }

  override async down(): Promise<void> {}
}
