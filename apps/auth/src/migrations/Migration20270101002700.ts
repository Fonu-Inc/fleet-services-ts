import { Migration } from '@mikro-orm/migrations';

/** The installer app: online status with its own log, a PIN step at sign-in, and the job position picked on the map. */
export class Migration20270101002700 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table installers
      add column if not exists availability varchar(12) not null default 'available',
      add column if not exists availability_changed_at timestamptz null`);
    this.addSql(`update installers set availability = 'unavailable' where work_preferences->>'availability' = 'unavailable'`);
    this.addSql('alter table installers drop constraint if exists installers_availability_check');
    this.addSql(`alter table installers add constraint installers_availability_check check (availability in ('available', 'unavailable'))`);

    this.addSql(`create table if not exists installer_availability_changes (
      id uuid primary key,
      installer_id varchar(64) not null references installers (id) on delete cascade,
      availability varchar(12) not null check (availability in ('available', 'unavailable')),
      changed_at timestamptz not null,
      changed_by_id varchar(64) not null,
      changed_by_name varchar(160) not null,
      changed_by_role varchar(40) not null
    )`);
    this.addSql(`create index if not exists installer_availability_changes_installer_idx
      on installer_availability_changes (installer_id, changed_at desc)`);

    this.addSql('alter table auth_user_pins add column if not exists login_version integer not null default 0');

    this.addSql(`alter table installation_orders
      add column if not exists latitude double precision null,
      add column if not exists longitude double precision null`);
  }

  override async down(): Promise<void> {
    this.addSql('alter table installation_orders drop column if exists latitude, drop column if exists longitude');
    this.addSql('alter table auth_user_pins drop column if exists login_version');
    this.addSql('drop table if exists installer_availability_changes');
    this.addSql('alter table installers drop column if exists availability, drop column if exists availability_changed_at');
  }
}
