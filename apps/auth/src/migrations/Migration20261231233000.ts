import { Migration } from '@mikro-orm/migrations';

/** Public tracker ports behind the host proxy (one settings row) and each tracker's permanent pool port. */
export class Migration20261231233000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists tracker_port_settings (
      id smallint primary key default 1,
      range_start integer not null default 5100,
      range_end integer not null default 5131,
      pool_ports integer[] not null default '{5100,5101,5102,5103}',
      enrolment_port integer null,
      previous_enrolment_port integer null,
      rotated_at timestamptz null,
      rotation_interval_minutes integer not null default 1440,
      grace_minutes integer not null default 120,
      updated_at timestamptz not null default now(),
      constraint tracker_port_settings_single_row check (id = 1),
      constraint tracker_port_settings_range_check check (range_start >= 1024 and range_end <= 65535 and range_end > range_start),
      constraint tracker_port_settings_pool_check check (cardinality(pool_ports) > 0),
      constraint tracker_port_settings_timing_check check (rotation_interval_minutes >= 60 and grace_minutes >= 0 and grace_minutes < rotation_interval_minutes))`);
    this.addSql(`insert into tracker_port_settings (id) values (1) on conflict (id) do nothing`);

    this.addSql(`create table if not exists tracker_pool_assignments (
      fleet_device_id varchar(64) primary key,
      imei varchar(32) null,
      pool_port integer not null,
      assigned_at timestamptz not null default now())`);
    this.addSql('create index if not exists tracker_pool_assignments_port_idx on tracker_pool_assignments (pool_port)');
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists tracker_pool_assignments');
    this.addSql('drop table if exists tracker_port_settings');
  }
}
