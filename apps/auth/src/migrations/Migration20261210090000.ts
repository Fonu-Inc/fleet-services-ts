import { Migration } from '@mikro-orm/migrations';

/**
 * One email, one account per app. A person can be a tenant admin in the main
 * app, platform staff in admin and a device partner in the installer app,
 * each a separate account with its own password.
 *
 * The app is computed from role_id, with the same split as NON_TENANT_ROLE_IDS
 * in @shared/access (a unit test keeps the two in step): admin 4, 9, 10, 11;
 * installer 12, 13; every other role, custom tenant roles included, tenant.
 */
const PORTAL = `(case when role_id in (4, 9, 10, 11) then 'admin' when role_id in (12, 13) then 'installer' else 'tenant' end)`;

export class Migration20261210090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "auth_users" drop constraint if exists "auth_users_email_unique";`);
    this.addSql(`create unique index if not exists "auth_users_email_portal_unique" on "auth_users" (lower("email"), ${PORTAL});`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "auth_users_email_portal_unique";`);
    this.addSql(`alter table "auth_users" add constraint "auth_users_email_unique" unique ("email");`);
  }
}

export const AUTH_USERS_PORTAL_SQL = PORTAL;
