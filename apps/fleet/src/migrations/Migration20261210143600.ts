import { Migration } from "@mikro-orm/migrations";

/**
 * Maintenance records get their own service category and workshop. The web form
 * used to write the category into description, so those values move across.
 */
export class Migration20261210143600 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_maintenance_records" add column if not exists "service_category" varchar(100) null;`);
    this.addSql(`alter table "fleet_maintenance_records" add column if not exists "workshop" varchar(150) null;`);
    this.addSql(`update "fleet_maintenance_records"
      set "service_category" = "description", "description" = null
      where "service_category" is null and "description" in (
        'Oil Change', 'Tire Rotation', 'Brake Service', 'Engine Tune-Up', 'Transmission Service',
        'Battery Replacement', 'Air Filter Replacement', 'Coolant Flush', 'Suspension Repair',
        'Electrical Diagnostics', 'General Inspection', 'Other'
      );`);
  }

  override async down(): Promise<void> {
    this.addSql(`update "fleet_maintenance_records" set "description" = "service_category"
      where "description" is null and "service_category" is not null;`);
    this.addSql(`alter table "fleet_maintenance_records" drop column if exists "workshop";`);
    this.addSql(`alter table "fleet_maintenance_records" drop column if exists "service_category";`);
  }
}
