import { Migration } from '@mikro-orm/migrations';

/**
 * Back-office staff (order manager 14, customer support partner 15) sign in to
 * the admin app, so their accounts share the admin scope. Same split as
 * NON_TENANT_ROLE_IDS in @shared/access.
 */
const SCOPE = `(case when role_id in (4, 9, 10, 11, 14, 15) then 'admin' when role_id in (12) then 'installer' when role_id in (13) then 'partner' else 'tenant' end)`;
const PREVIOUS = `(case when role_id in (4, 9, 10, 11) then 'admin' when role_id in (12) then 'installer' when role_id in (13) then 'partner' else 'tenant' end)`;

export class Migration20261216130000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`drop index if exists "auth_users_email_scope_unique";`);
    this.addSql(`create unique index if not exists "auth_users_email_scope_unique" on "auth_users" (lower("email"), ${SCOPE});`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "auth_users_email_scope_unique";`);
    this.addSql(`create unique index if not exists "auth_users_email_scope_unique" on "auth_users" (lower("email"), ${PREVIOUS});`);
  }
}

export const AUTH_USERS_SCOPE_SQL = SCOPE;
