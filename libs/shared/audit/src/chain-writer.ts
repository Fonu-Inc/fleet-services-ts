import { GENESIS_HASH, hashAuditEntry, type HashableAuditEntry } from "./hash-chain";

export type ChainConnection = {
  execute(sql: string, params?: unknown[]): Promise<unknown>;
};

export type SealedEntry = {
  prevHash: string;
  rowHash: string;
};

/**
 * Returns the link fields for the row about to be inserted, holding a per-tenant xact lock so concurrent
 * appends cannot fork the chain. MUST run in the same transaction as the insert, or the lock buys nothing.
 */
export async function sealAuditEntry(
  connection: ChainConnection,
  tableName: string,
  entry: HashableAuditEntry,
): Promise<SealedEntry> {
  await connection.execute("select pg_advisory_xact_lock(hashtext(?)::bigint)", [
    `${tableName}:${entry.tenantId}`,
  ]);

  const head = (await connection.execute(
    `select row_hash from "${tableName}" where tenant_id = ? order by seq desc limit 1`,
    [entry.tenantId],
  )) as Array<{ row_hash: string | null }>;

  const prevHash = head[0]?.row_hash ?? GENESIS_HASH;
  return { prevHash, rowHash: hashAuditEntry(entry, prevHash) };
}
