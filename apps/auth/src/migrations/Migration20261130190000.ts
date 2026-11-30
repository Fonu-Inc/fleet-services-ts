import { Migration } from '@mikro-orm/migrations';

export class Migration20261130190000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists fleet_sync_retries (
      id uuid primary key, call jsonb not null, attempts int not null default 0, last_error text,
      next_attempt_at timestamptz, created_at timestamptz not null default now())`);
    this.addSql('create index if not exists fleet_sync_retries_due_idx on fleet_sync_retries (next_attempt_at) where next_attempt_at is not null');
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists fleet_sync_retries');
  }
}
