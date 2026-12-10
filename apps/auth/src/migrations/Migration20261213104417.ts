import { Migration } from '@mikro-orm/migrations';

export class Migration20261213104417 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "auth_organization_settings" add column if not exists "security" jsonb not null default '{}';`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "auth_organization_settings" drop column if exists "security";`);
  }
}
