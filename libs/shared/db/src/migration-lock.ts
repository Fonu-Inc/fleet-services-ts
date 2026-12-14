import type { MikroORM } from "@mikro-orm/core";
import { onOneConnection, runOrDispose, type LockedClient, type LockKnex } from "./locked-connection";

// One id for every service: they all migrate the same database.
const MIGRATION_LOCK_ID = 8_246_113_070_001;

// Must stay below the deployments' startupProbe budget, so a stuck replica restarts instead of holding a connection.
const LOCK_WAIT_MS = 120_000;

/**
 * Every replica migrates at startup and concurrent "create table if not exists" races on pg_type,
 * so only one process migrates at a time. A crash drops the session and frees the lock.
 */
export function runMigrationsExclusively(orm: MikroORM): Promise<void> {
  return onOneConnection(orm, async (knex, client) => {
    await acquireLock(knex, client);
    try {
      await orm.getMigrator().up();
    } finally {
      await runOrDispose(knex, client, "select pg_advisory_unlock(?)", [MIGRATION_LOCK_ID]);
    }
  });
}

// lock_timeout also covers the migration's DDL, so it is set only around the wait.
async function acquireLock(knex: LockKnex, client: LockedClient): Promise<void> {
  await knex.raw(`set lock_timeout = ${LOCK_WAIT_MS}`).connection(client);
  try {
    await knex.raw("select pg_advisory_lock(?)", [MIGRATION_LOCK_ID]).connection(client);
  } finally {
    await runOrDispose(knex, client, "reset lock_timeout");
  }
}
