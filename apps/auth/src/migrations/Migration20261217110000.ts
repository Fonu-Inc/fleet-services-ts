import { Migration } from '@mikro-orm/migrations';

/** KYC settled before deciders were recorded was settled automatically, so name the system. */
export class Migration20261217110000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`update "kyc_records" set "decided_by" = '{"kind":"system"}'::jsonb, "decided_at" = coalesce("decided_at", "verified_at", "updated_at")
      where "status" in ('verified', 'rejected') and "decided_by" is null;`);
  }

  override async down(): Promise<void> {}
}
