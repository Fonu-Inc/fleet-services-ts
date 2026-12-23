import { createHmac, timingSafeEqual } from 'node:crypto';
import type { LivenessResult, LivenessStatus } from '../../domain/liveness';

export function header(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

/** Over the raw bytes as sent; a re-serialised body would not hash the same. */
export function signatureValid(
  algorithm: 'sha256' | 'sha512',
  secret: string,
  rawBody: Buffer,
  signature: string | undefined,
): boolean {
  if (!secret || !signature) return false;
  const expected = Buffer.from(createHmac(algorithm, secret).update(rawBody).digest('hex'));
  const given = Buffer.from(signature.trim().toLowerCase());
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function parseJson(rawBody: Buffer): unknown {
  try {
    return JSON.parse(rawBody.toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

export function read(source: unknown, ...path: string[]): unknown {
  let current = source;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

export function text(source: unknown, ...path: string[]): string | null {
  const value = read(source, ...path);
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number') return String(value);
  return null;
}

export function score(source: unknown, ...path: string[]): number | null {
  const value = read(source, ...path);
  const number = typeof value === 'string' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : null;
}

export function result(
  reference: string,
  status: LivenessStatus,
  livenessScore: number | null,
  matchScore: number | null,
  reason: string | null,
  checked: Pick<LivenessResult, 'face' | 'checkedId'> = { face: 'unknown', checkedId: null },
): LivenessResult {
  return { reference, status, livenessScore, matchScore, reason, ...checked };
}
