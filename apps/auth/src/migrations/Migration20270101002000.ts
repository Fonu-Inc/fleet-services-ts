import { Migration } from '@mikro-orm/migrations';

/** No trials: neutralise trial lengths; tenant_trials rows are kept but no longer read. */
export class Migration20270101002000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`update "plan_entitlements" set "trial_days" = 0 where "trial_days" <> 0;`);
    this.addSql(`update "system_subscription_plans" set "trial_days" = null where "trial_days" is not null;`);
    this.addSql(`update "enforcement_settings" set "onboarding_trial_days_override" = null
      where "onboarding_trial_days_override" is not null;`);
  }

  override async down(): Promise<void> {}
}
