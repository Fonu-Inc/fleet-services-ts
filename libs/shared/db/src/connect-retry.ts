import { Logger } from "@nestjs/common";
import { attempt } from "@shared/errors";

const TRANSIENT_NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
]);

/** Postgres "shutting down", "starting up", the connection-exception class, and out of memory or connections. */
const TRANSIENT_PG_CODES = /^(57P0[1-3]|08\w{3}|53[23]00)$/;

export interface ConnectRetryOptions {
  label: string;
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

const logger = new Logger("DbConnect");

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/** The database being away, not saying no: a bad password or broken migration must fail at once. */
export function isTransientDbError(error: unknown): boolean {
  const code = errorCode(error);
  if (code && (TRANSIENT_NETWORK_CODES.has(code) || TRANSIENT_PG_CODES.test(code))) {
    return true;
  }
  const name = (error as { name?: unknown } | null)?.name;
  const message = error instanceof Error ? error.message : "";
  return name === "KnexTimeoutError" || /connection terminated|ECONNRESET|ECONNREFUSED/i.test(message);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Retries a DB start-up step with exponential backoff while the database is unreachable, then rethrows so the
 * orchestrator's restart is the backstop. The default (~2.5 minutes) fits inside the 5-minute startup probes.
 */
export async function retryDbConnect<T>(
  operation: () => Promise<T>,
  { label, attempts = Number(process.env.DB_CONNECT_ATTEMPTS) || 14, baseDelayMs = 1_000, maxDelayMs = 15_000 }: ConnectRetryOptions,
): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    const result = await attempt(operation);
    if (result.ok) return result.value;
    if (tries >= attempts || !isTransientDbError(result.error)) throw result.error;
    const delayMs = Math.min(baseDelayMs * 2 ** (tries - 1), maxDelayMs);
    logger.warn(`${label}: database unavailable, attempt ${tries}/${attempts}, retrying in ${delayMs}ms`);
    await sleep(delayMs);
  }
}
