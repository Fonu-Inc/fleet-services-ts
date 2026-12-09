import { Migration } from "@mikro-orm/migrations";

/** Plate and registration are separate fields; existing rows keep null and read the plate as their registration. */
export class Migration20261209120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_vehicles" add column if not exists "registration_number" varchar(64) null;`);
    this.addSql(`create index if not exists "fleet_vehicles_tenant_id_registration_number_index" on "fleet_vehicles" ("tenant_id", "registration_number");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "fleet_vehicles_tenant_id_registration_number_index";`);
    this.addSql(`alter table "fleet_vehicles" drop column if exists "registration_number";`);
  }
}
