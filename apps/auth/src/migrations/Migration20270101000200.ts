import { Migration } from '@mikro-orm/migrations';

/** Device partners acknowledge the reports Platform Admin sends about their installers. */
export class Migration20270101000200 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "installer_reports"
      add column if not exists "acknowledged_at" timestamptz null,
      add column if not exists "acknowledged_by" varchar(64) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "installer_reports" drop column if exists "acknowledged_at", drop column if exists "acknowledged_by";`);
  }
}
