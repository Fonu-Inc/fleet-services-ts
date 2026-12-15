import { Migration } from '@mikro-orm/migrations';

/** Plan periods are fixed at 365 and 30 days; plans with no features get the list the apply flow showed before. */
export class Migration20261231110000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`update "m2m_license_plans" set "validity_days" = 365, "monthly_validity_days" = 30;`);
    this.addSql(`update "m2m_license_plans" set "components" = '["GPS tracking device", "MTN SIM and data connectivity", "Platform licence", "Mobile app and web portal access", "Real-time vehicle tracking", "Trip history and route playback", "Geofencing and location alerts", "Vehicle security and theft alerts", "Driving behaviour monitoring", "Vehicle maintenance reminders", "Vehicle usage reports and analytics", "Customer support"]'::jsonb where "components" is null or "components" = '[]'::jsonb;`);
  }

  override async down(): Promise<void> {}
}
