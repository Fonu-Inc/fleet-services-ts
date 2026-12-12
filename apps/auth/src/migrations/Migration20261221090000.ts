import { Migration } from '@mikro-orm/migrations';
import { organizationNameKey } from '../contexts/onboarding/domain/identity-claims';

const PLACEHOLDER_KEY = organizationNameKey('Truckmoov Tenant');

type Candidate = { holder_kind: string; holder_id: string; name: string | null; since: Date | string | null };

/**
 * One holder per organisation name across live applications and tenants.
 *
 * Existing duplicates keep the oldest holder; the others are listed in the
 * migration output and left untouched, and are refused the name on their next
 * rename, submission or approval.
 */
export class Migration20261221090000 extends Migration {
  override async up(): Promise<void> {
    await this.execute(`create table if not exists "organization_names" (
      "name_key" text not null,
      "holder_kind" varchar(16) not null,
      "holder_id" varchar(255) not null,
      "organization_name" text not null,
      "created_at" timestamptz not null default now(),
      constraint "organization_names_pkey" primary key ("name_key")
    );`);
    await this.execute(
      `create index if not exists "organization_names_holder_index" on "organization_names" ("holder_kind", "holder_id");`,
    );

    const candidates = (await this.execute(`
      select case when a.tenant_id is null then 'application' else 'tenant' end as holder_kind,
             coalesce(a.tenant_id, a.id) as holder_id,
             a.organization_name as name,
             a.created_at as since
        from onboarding_applications a
       where a.status in ('draft', 'submitted', 'under_review', 'changes_requested', 'approved')
      union all
      select 'tenant', t.tenant_id, t.display_name, t.since from (
        select ids.tenant_id,
               coalesce(nullif(btrim(s.branding->>'organizationName'), ''), o.company->>'companyName') as display_name,
               coalesce(o.created_at, s.updated_at) as since
          from (select tenant_id from auth_organization_settings
                union select tenant_id from system_tenant_onboardings) ids
          left join auth_organization_settings s on s.tenant_id = ids.tenant_id
          left join lateral (
            select company, created_at from system_tenant_onboardings
             where tenant_id = ids.tenant_id order by created_at desc limit 1
          ) o on true
      ) t
      union all
      select 'tenant', b.tenant_id, b.company_name, b.updated_at from tenant_business_info b
    `)) as Candidate[];

    const holders = new Map<string, Candidate>();
    const refused: Array<{ candidate: Candidate; heldBy: Candidate }> = [];
    const ordered = candidates
      .map((candidate) => ({
        candidate,
        key: candidate.name ? organizationNameKey(candidate.name) : '',
        since: candidate.since ? new Date(candidate.since).getTime() : Number.MAX_SAFE_INTEGER,
      }))
      .filter((entry) => entry.key && entry.key !== PLACEHOLDER_KEY)
      .sort((a, b) => a.since - b.since);
    for (const { candidate, key } of ordered) {
      const held = holders.get(key);
      if (!held) holders.set(key, candidate);
      else if (held.holder_kind !== candidate.holder_kind || held.holder_id !== candidate.holder_id) {
        refused.push({ candidate, heldBy: held });
      }
    }

    const rows = [...holders.entries()];
    for (let i = 0; i < rows.length; i += 500) {
      const batch = rows.slice(i, i + 500);
      await this.execute(
        `insert into "organization_names" ("name_key", "holder_kind", "holder_id", "organization_name", "created_at")
         values ${batch.map(() => '(?, ?, ?, ?, now())').join(', ')}
         on conflict ("name_key") do nothing`,
        batch.flatMap(([key, holder]) => [key, holder.holder_kind, holder.holder_id, holder.name!.trim()]),
      );
    }

    for (const { candidate, heldBy } of refused) {
      console.warn(
        `organization_names: ${candidate.holder_kind} ${candidate.holder_id} "${candidate.name}" duplicates ${heldBy.holder_kind} ${heldBy.holder_id} "${heldBy.name}", left unreserved`,
      );
    }
  }

  override async down(): Promise<void> {
    await this.execute(`drop table if exists "organization_names";`);
  }
}
