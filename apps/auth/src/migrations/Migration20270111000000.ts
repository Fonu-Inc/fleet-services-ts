import { Migration } from '@mikro-orm/migrations';

export class Migration20270111000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "onboarding_vehicle_checks" alter column "application_id" drop not null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`delete from "onboarding_vehicle_checks" where "application_id" is null;`);
    this.addSql(`alter table "onboarding_vehicle_checks" alter column "application_id" set not null;`);
  }
}
