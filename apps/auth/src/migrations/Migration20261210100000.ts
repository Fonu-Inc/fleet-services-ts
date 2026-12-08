import { Migration } from '@mikro-orm/migrations';

/**
 * A device partner is its own identity, apart from an installer with the same
 * email, though both use the installer app: the index splits them.
 * Same split as NON_TENANT_ROLE_IDS in @shared/access (a unit test keeps the
 * two in step): admin 4, 9, 10, 11; installer 12; partner 13; every other
 * role, custom tenant roles included, tenant.
 */
const SCOPE = `(case when role_id in (4, 9, 10, 11) then 'admin' when role_id in (12) then 'installer' when role_id in (13) then 'partner' else 'tenant' end)`;
const PER_APP = `(case when role_id in (4, 9, 10, 11) then 'admin' when role_id in (12, 13) then 'installer' else 'tenant' end)`;

export class Migration20261210100000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`drop index if exists "auth_users_email_portal_unique";`);
    this.addSql(`create unique index if not exists "auth_users_email_scope_unique" on "auth_users" (lower("email"), ${SCOPE});`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "auth_users_email_scope_unique";`);
    this.addSql(`create unique index if not exists "auth_users_email_portal_unique" on "auth_users" (lower("email"), ${PER_APP});`);
  }
}

export const AUTH_USERS_SCOPE_SQL = SCOPE;
