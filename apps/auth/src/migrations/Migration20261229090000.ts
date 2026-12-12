import { Migration } from '@mikro-orm/migrations';
import { buildDefaultSystemFeatureFlags } from '../system-feature-flag.repository';

/** Feature flags as a tree under the owner_operator and enterprise roots, optionally limited to plans. */
export class Migration20261229090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "system_feature_flags" add column if not exists "parent_keys" jsonb not null default '[]';`);
    this.addSql(`alter table "system_feature_flags" add column if not exists "plan_codes" jsonb null;`);
    for (const flag of buildDefaultSystemFeatureFlags()) {
      this.addSql(
        `insert into "system_feature_flags" ("id", "scope", "feature_key", "feature_name", "feature_description", "parent_keys", "is_enabled", "rollout_percentage", "category", "phase")
         values (${literal(flag.id)}, 'platform', ${literal(flag.featureKey)}, ${literal(flag.featureName)}, ${literal(flag.featureDescription)}, ${literal(JSON.stringify(flag.parentKeys))}::jsonb, ${flag.isEnabled}, 100, ${literal(flag.category)}, ${literal(flag.phase)})
         on conflict ("feature_key") do update set "parent_keys" = excluded."parent_keys", "category" = excluded."category";`,
      );
    }
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "system_feature_flags" drop column if exists "plan_codes";`);
    this.addSql(`alter table "system_feature_flags" drop column if exists "parent_keys";`);
  }
}

function literal(value: string | null): string {
  return value === null ? 'null' : `'${value.replace(/'/g, "''")}'`;
}
