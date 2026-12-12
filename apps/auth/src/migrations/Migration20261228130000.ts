import { Migration } from '@mikro-orm/migrations';

/** The LGA gets its own column; city becomes the town or area. Older rows keep the LGA in city. */
export class Migration20261228130000 extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table onboarding_applications add column if not exists lga varchar(80) null');
    this.addSql('alter table installation_orders add column if not exists lga varchar(80) null');
  }

  override async down(): Promise<void> {
    this.addSql('alter table installation_orders drop column if exists lga');
    this.addSql('alter table onboarding_applications drop column if exists lga');
  }
}
