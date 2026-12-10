import { Migration } from '@mikro-orm/migrations';

const NAME_KEY = `regexp_replace(
  btrim(regexp_replace(replace(lower(a.organization_name), '&', ' and '), '[^[:alnum:]]+', ' ', 'g')),
  '( (ltd|limited|plc|llc|inc|incorporated))+$', ''
)`;

/** Live enterprise applications claim their company name, as new ones do on every write. */
export class Migration20261216140000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`insert into "onboarding_identity_claims" ("id", "application_id", "claim_type", "claim_value", "created_at")
      select gen_random_uuid()::text, keyed.id, 'organization_name',
        case when length(keyed.name_key) <= 128 then keyed.name_key else encode(sha256(convert_to(keyed.name_key, 'UTF8')), 'hex') end,
        now()
      from (
        select a.id, ${NAME_KEY} as name_key
        from "onboarding_applications" a
        where a.applicant_type = 'enterprise'
          and a.status in ('draft', 'submitted', 'under_review', 'changes_requested', 'approved')
      ) keyed
      where keyed.name_key <> ''
        and not exists (
          select 1 from "onboarding_identity_claims" c
          where c.application_id = keyed.id and c.claim_type = 'organization_name'
        );`);
  }

  override async down(): Promise<void> {
    this.addSql(`delete from "onboarding_identity_claims" where "claim_type" = 'organization_name';`);
  }
}
