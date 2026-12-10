import { Migration } from "@mikro-orm/migrations";

/** Deleting a vehicle left it in its fleet; drop those rows so fleet counts only name vehicles that exist. */
export class Migration20261210143500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`delete from "fleet_group_vehicles" g
      where not exists (select 1 from "fleet_vehicles" v where v."id" = g."vehicle_id" and v."tenant_id" = g."tenant_id");`);
  }

  override async down(): Promise<void> {
    // The deleted rows named vehicles that no longer exist; there is nothing to put back.
  }
}
