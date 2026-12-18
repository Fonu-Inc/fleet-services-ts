import { Migration } from "@mikro-orm/migrations";

/** A person can clear an alert from their own notification bell; reads already live here. */
export class Migration20261231182000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_geofence_alert_reads" add column if not exists "cleared_at" timestamptz null;`);
    this.addSql(`create index if not exists "fleet_geofence_alert_reads_reader_idx" on "fleet_geofence_alert_reads" ("tenant_id", "read_by");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "fleet_geofence_alert_reads_reader_idx";`);
    this.addSql(`alter table "fleet_geofence_alert_reads" drop column if exists "cleared_at";`);
  }
}
