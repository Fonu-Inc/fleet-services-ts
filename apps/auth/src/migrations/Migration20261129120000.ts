import { Migration } from '@mikro-orm/migrations';

export class Migration20261129120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table system_tenant_onboardings add column if not exists m2m_plan_code varchar(64) null');
  }

  override async down(): Promise<void> {
    this.addSql('alter table system_tenant_onboardings drop column if exists m2m_plan_code');
  }
}
