import { createHash } from "node:crypto";

/** The prev_hash of the first entry in a chain. */
export const GENESIS_HASH = "0".repeat(64);

/** The fields the hash covers; anything else can change without breaking the chain. */
export type HashableAuditEntry = {
  id: string;
  tenantId: string;
  action: string;
  entityType: string;
  entityId: string;
  actorId: string | null;
  actorRole: string | null;
  summary: string | null;
  metadata: unknown;
  occurredAt: string;
};

/** JSON with sorted keys, so equal metadata built in a different order hashes the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
}

// Length-prefixed so ("ab", "c") and ("a", "bc") never share a hash.
function canonicalBody(entry: HashableAuditEntry): string {
  const fields = [
    entry.id,
    entry.tenantId,
    entry.action,
    entry.entityType,
    entry.entityId,
    entry.actorId ?? "",
    entry.actorRole ?? "",
    entry.summary ?? "",
    canonicalJson(entry.metadata ?? {}),
    new Date(entry.occurredAt).toISOString(),
  ];
  return fields.map((field) => `${field.length}:${field}`).join("|");
}

/** prev_hash is hashed in, so editing any entry invalidates every later hash. */
export function hashAuditEntry(entry: HashableAuditEntry, prevHash: string): string {
  return createHash("sha256")
    .update(`${prevHash}|${canonicalBody(entry)}`)
    .digest("hex");
}

export type ChainLink = HashableAuditEntry & {
  seq: number;
  prevHash: string;
  rowHash: string;
};

export type ChainBreak = {
  seq: number;
  id: string;
  reason: "hash_mismatch" | "broken_link";
};

/** The first entry that does not verify, or null. Pass the last checked hash as `expectedPrev` to resume in batches. */
export function findChainBreak(links: readonly ChainLink[], expectedPrev: string = GENESIS_HASH): ChainBreak | null {
  for (const link of links) {
    if (link.prevHash !== expectedPrev) {
      return { seq: link.seq, id: link.id, reason: "broken_link" };
    }
    if (hashAuditEntry(link, link.prevHash) !== link.rowHash) {
      return { seq: link.seq, id: link.id, reason: "hash_mismatch" };
    }
    expectedPrev = link.rowHash;
  }

  return null;
}
