import { Migration } from '@mikro-orm/migrations';

export class Migration20261128160000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table device_setup_stock_reviews (
      request_id varchar(64) primary key,
      model_id varchar(255) not null references system_device_models(id),
      reviewed_mix jsonb not null,
      wait_for_remainder boolean not null,
      created_at timestamptz not null default now()
    );`);
  }

  override async down(): Promise<void> {
    this.addSql('drop table device_setup_stock_reviews;');
  }
}
