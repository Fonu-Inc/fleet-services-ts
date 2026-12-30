import { Migration } from '@mikro-orm/migrations';

/**
 * Owner operators sign in with their MTN number and an SMS code. The number lives in profile.phoneNumber in
 * several spellings, so a trigger keeps a +234 copy in sign_in_phone, unique across owner operators.
 * Numbers already shared by two owner operators stay unset until one of them changes it.
 */
export class Migration20270108000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create or replace function fleetpro_nigerian_e164(raw text) returns text language sql immutable as $$
      select case when n ~ '^[789][01][0-9]{8}$' then '+234' || n end from (
        select case when d ~ '^234[0-9]{10}$' then substr(d, 4) when d ~ '^0[0-9]{10}$' then substr(d, 2) else d end n
        from (select regexp_replace(coalesce(raw, ''), '[^0-9]', '', 'g') d) x
      ) y
    $$`);
    this.addSql('alter table "auth_users" add column if not exists "sign_in_phone" varchar(16) null');
    this.addSql(`update "auth_users" u set "sign_in_phone" = p.phone from (
        select u.id, fleetpro_nigerian_e164(u."profile"->>'phoneNumber') phone,
          count(*) over (partition by fleetpro_nigerian_e164(u."profile"->>'phoneNumber')) n
        from "auth_users" u join "auth_roles" r on r.id = u.role_id where r.name = 'OWNER_OPERATOR'
      ) p where p.id = u.id and p.n = 1 and p.phone is not null`);
    this.addSql('create unique index if not exists "auth_users_sign_in_phone_unique" on "auth_users" ("sign_in_phone") where "sign_in_phone" is not null');
    this.addSql(`create or replace function auth_users_sign_in_phone() returns trigger language plpgsql as $$
      begin
        new.sign_in_phone := case when exists (select 1 from auth_roles r where r.id = new.role_id and r.name = 'OWNER_OPERATOR')
          then fleetpro_nigerian_e164(new.profile->>'phoneNumber') end;
        return new;
      end $$`);
    this.addSql('drop trigger if exists "auth_users_sign_in_phone" on "auth_users"');
    this.addSql(`create trigger "auth_users_sign_in_phone" before insert or update of "profile", "role_id" on "auth_users"
      for each row execute function auth_users_sign_in_phone()`);

    this.addSql(`insert into "onboarding_identity_claims" ("id", "application_id", "claim_type", "claim_value", "created_at")
      select gen_random_uuid()::text, a.id, 'owner_operator_phone', a.organization_phone, now() from "onboarding_applications" a
      where a.applicant_type = 'owner_operator' and coalesce(a.organization_phone, '') <> ''
        and not exists (select 1 from "onboarding_identity_claims" c where c.application_id = a.id and c.claim_type = 'owner_operator_phone')`);

    this.addSql(`create table if not exists "auth_phone_sign_in_codes" (
      "id" uuid primary key,
      "phone" varchar(16) not null,
      "user_id" varchar(64) null,
      "code_hash" varchar(64) not null,
      "attempts" int not null default 0,
      "created_at" timestamptz not null default now(),
      "expires_at" timestamptz not null,
      "used_at" timestamptz null
    )`);
    this.addSql('create index if not exists "auth_phone_sign_in_codes_phone_idx" on "auth_phone_sign_in_codes" ("phone", "created_at" desc)');
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "auth_phone_sign_in_codes"');
    this.addSql('drop trigger if exists "auth_users_sign_in_phone" on "auth_users"');
    this.addSql('drop function if exists auth_users_sign_in_phone()');
    this.addSql('drop index if exists "auth_users_sign_in_phone_unique"');
    this.addSql('alter table "auth_users" drop column if exists "sign_in_phone"');
    this.addSql('drop function if exists fleetpro_nigerian_e164(text)');
  }
}
