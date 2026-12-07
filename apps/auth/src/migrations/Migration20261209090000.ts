import { Migration } from '@mikro-orm/migrations';

/**
 * Device models get a version, an encrypted SMS password, and a pending revision:
 * an edit to an approved model waits there for Platform Admin approval while the live version stays in use.
 */
export class Migration20261209090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "device_partner_models"
      add column if not exists "version" int not null default 1,
      add column if not exists "sms_password_enc" text null,
      add column if not exists "pending_revision" jsonb null,
      add column if not exists "revision_rejection_reason" text null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "device_partner_models"
      drop column if exists "revision_rejection_reason",
      drop column if exists "pending_revision",
      drop column if exists "sms_password_enc",
      drop column if exists "version";`);
  }
}
