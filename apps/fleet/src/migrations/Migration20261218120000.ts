import { Migration } from "@mikro-orm/migrations";

/** A fitted device always points at a real vehicle; only uninstalled stock may have none. */
export class Migration20261218120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_devices" drop constraint if exists "fleet_devices_installed_has_vehicle";`);
    this.addSql(`alter table "fleet_devices" add constraint "fleet_devices_installed_has_vehicle" check (
      "vehicle_id" is not null
      or ("lifecycle_status" <> 'assigned'
        and not ("lifecycle_status" = 'suspended' and "pre_suspension_lifecycle_status" = 'assigned'))
    );`);
    this.addSql(`alter table "fleet_devices" drop constraint if exists "fleet_devices_vehicle_id_fk";`);
    this.addSql(`alter table "fleet_devices" add constraint "fleet_devices_vehicle_id_fk"
      foreign key ("vehicle_id") references "fleet_vehicles" ("id") on update cascade on delete restrict;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "fleet_devices" drop constraint if exists "fleet_devices_vehicle_id_fk";`);
    this.addSql(`alter table "fleet_devices" drop constraint if exists "fleet_devices_installed_has_vehicle";`);
  }
}
