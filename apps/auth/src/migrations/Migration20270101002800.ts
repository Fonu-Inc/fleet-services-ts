import { Migration } from '@mikro-orm/migrations';

/**
 * Installers no longer go online or offline. installers.availability and availability_changed_at stay
 * for one release, because the copies still running while this one rolls out read them.
 */
export class Migration20270101002800 extends Migration {
  override async up(): Promise<void> {
    this.addSql('drop table if exists installer_availability_changes');
    this.addSql(`delete from installer_notifications where type = 'availability_reminder'`);
  }

  override async down(): Promise<void> {
    this.addSql(`create table if not exists installer_availability_changes (
      id uuid primary key,
      installer_id varchar(64) not null references installers (id) on delete cascade,
      availability varchar(12) not null check (availability in ('available', 'unavailable')),
      changed_at timestamptz not null,
      changed_by_id varchar(64) not null,
      changed_by_name varchar(160) not null,
      changed_by_role varchar(40) not null
    )`);
  }
}
