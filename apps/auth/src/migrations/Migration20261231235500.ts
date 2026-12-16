import { Migration } from '@mikro-orm/migrations';

/** Owner operators created with the "Owner Operator" placeholder get the name from their application. */
export class Migration20261231235500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`update "auth_users" u
      set "profile" = jsonb_set(coalesce(u."profile", '{}'::jsonb), '{fullName}', to_jsonb(app.name))
      from (
        select distinct on (a."tenant_id", lower(a."business_email")) a."tenant_id", lower(a."business_email") as email,
          btrim(a."contact_full_name") as name
        from "onboarding_applications" a
        where a."tenant_id" is not null and btrim(coalesce(a."contact_full_name", '')) <> ''
        order by a."tenant_id", lower(a."business_email"), a."created_at" desc
      ) app
      where u."profile"->>'fullName' = 'Owner Operator'
        and app."tenant_id" = u."tenant_id"::text
        and app.email = lower(u."email");`);
  }

  override async down(): Promise<void> {}
}
