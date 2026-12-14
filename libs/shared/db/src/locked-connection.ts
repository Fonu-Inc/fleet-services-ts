import type { MikroORM } from "@mikro-orm/core";

export interface LockedClient {
  __knex__disposed?: unknown;
}

export interface LockKnex {
  raw(sql: string, bindings?: readonly unknown[]): {
    connection(conn: LockedClient): Promise<unknown>;
  };
  client: {
    acquireConnection(): Promise<LockedClient>;
    releaseConnection(conn: LockedClient): Promise<unknown>;
  };
}

/**
 * Advisory locks are session-scoped, so lock, work and unlock must share one checked-out connection;
 * a pooled query would lock one session and unlock another.
 */
export async function onOneConnection<T>(orm: MikroORM, work: (knex: LockKnex, client: LockedClient) => Promise<T>): Promise<T> {
  const knex = (orm.em.getConnection() as unknown as { getKnex(): LockKnex }).getKnex();
  const client = await knex.client.acquireConnection();
  try {
    return await work(knex, client);
  } finally {
    await knex.client.releaseConnection(client);
  }
}

/** A session whose unlock or reset failed may still hold the lock, so the pool must destroy it, not reuse it. */
export async function runOrDispose(knex: LockKnex, client: LockedClient, sql: string, bindings?: readonly unknown[]): Promise<void> {
  await knex
    .raw(sql, bindings)
    .connection(client)
    .catch((error: unknown) => {
      client.__knex__disposed = error;
    });
}
