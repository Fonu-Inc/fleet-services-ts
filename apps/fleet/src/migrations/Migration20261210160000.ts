import { Migration } from "@mikro-orm/migrations";

/** One vehicle's or one driver's violations, for the per-subject filters on GET /fleet/violations. */
export class Migration20261210160000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create index if not exists "violations_tenant_vehicle_time_index" on "violations" ("tenant_id", "vehicle_id", "occurred_at" desc);`);
    this.addSql(`create index if not exists "violations_tenant_driver_time_index" on "violations" ("tenant_id", "driver_id", "occurred_at" desc);`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "violations_tenant_vehicle_time_index";`);
    this.addSql(`drop index if exists "violations_tenant_driver_time_index";`);
  }
}
