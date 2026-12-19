import { Migration } from '@mikro-orm/migrations';

// Each owner operator's latest application, found by tenant or, for accounts set up outside approval, by email.
const OWNER_APPLICATION = `select distinct on (u."id") u."id" as user_id, u."tenant_id"::text as tenant_id,
    btrim(a."contact_full_name") as name, btrim(a."organization_phone") as phone,
    btrim(a."street_address") as street, btrim(a."city") as city, btrim(a."state") as state
  from "auth_users" u
  join "auth_roles" r on r."id" = u."role_id"
  join "onboarding_applications" a on a."applicant_type" = 'owner_operator'
    and (a."tenant_id" = u."tenant_id"::text or lower(a."business_email") = lower(u."email"))
  where r."name" = 'OWNER_OPERATOR'
  order by u."id", (a."tenant_id" = u."tenant_id"::text) desc, a."created_at" desc`;

const blank = (path: string) => `lower(btrim(coalesce(${path}, ''))) in ('', 'owner operator')`;

/** Owner operator profiles take the name, phone, street, city and state they gave when applying, where still empty. */
export class Migration20270101002300 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`update "auth_users" u set "profile" = coalesce(u."profile", '{}'::jsonb)
        || case when ${blank(`u."profile"->>'fullName'`)} and app.name <> '' then jsonb_build_object('fullName', app.name) else '{}'::jsonb end
        || case when ${blank(`u."profile"->>'phoneNumber'`)} and app.phone <> '' then jsonb_build_object('phoneNumber', app.phone) else '{}'::jsonb end
      from (${OWNER_APPLICATION}) app
      where app.user_id = u."id";`);
    this.addSql(`update "auth_organization_settings" s set "branding" = coalesce(s."branding", '{}'::jsonb)
        || case when ${blank(`s."branding"->>'organizationName'`)} and app.name <> '' then jsonb_build_object('organizationName', app.name) else '{}'::jsonb end
        || case when ${blank(`s."branding"->>'phoneNumber'`)} and app.phone <> '' then jsonb_build_object('phoneNumber', app.phone) else '{}'::jsonb end
        || case when ${blank(`s."branding"->>'address'`)}
              or s."branding"->>'address' = app.street || ', ' || app.city || ', ' || app.state
            then jsonb_build_object('address', app.street) else '{}'::jsonb end
        || case when ${blank(`s."branding"->>'state'`)} then jsonb_build_object('state', app.state, 'city', app.city) else '{}'::jsonb end
      from (${OWNER_APPLICATION}) app
      where app.tenant_id = s."tenant_id"::text;`);
  }

  override async down(): Promise<void> {}
}
