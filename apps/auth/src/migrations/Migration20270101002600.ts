import { Migration } from '@mikro-orm/migrations';

/** 'review': the liveness check passed, but its face match or ID could not be confirmed, so an admin decides. */
export class Migration20270101002600 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "kyc_liveness_sessions" drop constraint if exists "kyc_liveness_sessions_status_check";`);
    this.addSql(`alter table "kyc_liveness_sessions" add constraint "kyc_liveness_sessions_status_check"
      check ("status" in ('pending', 'passed', 'review', 'failed', 'abandoned'));`);
  }

  override async down(): Promise<void> {
    this.addSql(`update "kyc_liveness_sessions" set "status" = 'failed' where "status" = 'review';`);
    this.addSql(`alter table "kyc_liveness_sessions" drop constraint if exists "kyc_liveness_sessions_status_check";`);
    this.addSql(`alter table "kyc_liveness_sessions" add constraint "kyc_liveness_sessions_status_check"
      check ("status" in ('pending', 'passed', 'failed', 'abandoned'));`);
  }
}
