import type { MikroORM } from "@mikro-orm/core";
import { onOneConnection, runOrDispose } from "./locked-connection";

export type ExclusiveResult<T> = { acquired: false } | { acquired: true; value: T };

/** Runs `task` only if no other session holds the advisory lock, skipping rather than waiting. */
export function runIfLockFree<T>(orm: MikroORM, lockId: number, task: () => Promise<T>): Promise<ExclusiveResult<T>> {
  return onOneConnection(orm, async (knex, client) => {
    const result = (await knex.raw("select pg_try_advisory_lock(?) as locked", [lockId]).connection(client)) as {
      rows?: Array<Record<string, unknown>>;
    };
    if (result.rows?.[0]?.locked !== true) return { acquired: false };
    try {
      return { acquired: true, value: await task() };
    } finally {
      await runOrDispose(knex, client, "select pg_advisory_unlock(?)", [lockId]);
    }
  });
}
