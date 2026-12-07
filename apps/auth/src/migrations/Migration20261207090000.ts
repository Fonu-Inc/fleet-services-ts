import { Migration } from '@mikro-orm/migrations';

/** Partners upload stock by IMEI only. Nothing writes sim_number any more; older rows keep theirs. */
export class Migration20261207090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table device_partner_restocks alter column sim_number drop not null');
  }

  override async down(): Promise<void> {
    this.addSql(`update device_partner_restocks set sim_number = '' where sim_number is null`);
    this.addSql('alter table device_partner_restocks alter column sim_number set not null');
  }
}
