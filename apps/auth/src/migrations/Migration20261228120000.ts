import { Migration } from '@mikro-orm/migrations';

/** An owner operator's name by role; older rows keep only contact_full_name. */
export class Migration20261228120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table onboarding_applications add column if not exists contact_first_name varchar(40) null');
    this.addSql('alter table onboarding_applications add column if not exists contact_middle_name varchar(40) null');
    this.addSql('alter table onboarding_applications add column if not exists contact_last_name varchar(40) null');
  }

  override async down(): Promise<void> {
    this.addSql('alter table onboarding_applications drop column if exists contact_last_name');
    this.addSql('alter table onboarding_applications drop column if exists contact_middle_name');
    this.addSql('alter table onboarding_applications drop column if exists contact_first_name');
  }
}
