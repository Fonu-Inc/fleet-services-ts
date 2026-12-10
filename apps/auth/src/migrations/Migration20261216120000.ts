import { Migration } from '@mikro-orm/migrations';
import { classifyAuditAction } from '../audit-classification';

/**
 * Category, severity and outcome on each audit row, so the admin screen can
 * filter the whole trail on the server instead of guessing from the action
 * name in the browser.
 *
 * Outside the hash chain like the names: they are a reading of the action the
 * chain already covers. Existing rows are classified here, the only update the
 * append-only trigger ever lets through, and only on these three columns.
 */
export class Migration20261216120000 extends Migration {
  override async up(): Promise<void> {
    await this.execute(`alter table "activity_logs" add column if not exists "category" varchar(16) null;`);
    await this.execute(`alter table "activity_logs" add column if not exists "severity" varchar(16) null;`);
    await this.execute(`alter table "activity_logs" add column if not exists "outcome" varchar(16) null;`);

    const pairs = (await this.execute(
      `select distinct "action", "entity_type" from "activity_logs" where "category" is null`,
    )) as Array<{ action: string; entity_type: string }>;

    await this.execute(`alter table "activity_logs" disable trigger "activity_logs_append_only";`);
    for (const pair of pairs) {
      const { category, severity, outcome } = classifyAuditAction(pair.action, pair.entity_type);
      await this.execute(
        `update "activity_logs" set "category" = ?, "severity" = ?, "outcome" = ?
          where "action" = ? and "entity_type" = ? and "category" is null`,
        [category, severity, outcome, pair.action, pair.entity_type],
      );
    }
    await this.execute(`alter table "activity_logs" enable trigger "activity_logs_append_only";`);

    await this.execute(
      `create index if not exists "activity_logs_category_occurred_at_index" on "activity_logs" ("category", "occurred_at" desc);`,
    );
    await this.execute(`create index if not exists "activity_logs_severity_index" on "activity_logs" ("severity");`);
    await this.execute(`create index if not exists "activity_logs_outcome_index" on "activity_logs" ("outcome");`);
  }

  override async down(): Promise<void> {
    await this.execute(`drop index if exists "activity_logs_outcome_index";`);
    await this.execute(`drop index if exists "activity_logs_severity_index";`);
    await this.execute(`drop index if exists "activity_logs_category_occurred_at_index";`);
    await this.execute(`alter table "activity_logs" drop column if exists "outcome";`);
    await this.execute(`alter table "activity_logs" drop column if exists "severity";`);
    await this.execute(`alter table "activity_logs" drop column if exists "category";`);
  }
}
