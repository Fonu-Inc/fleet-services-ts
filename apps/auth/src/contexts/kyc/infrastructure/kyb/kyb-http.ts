import type { KybCheckResult, KybVerificationCheck } from '../../domain/kyc';
import {
  joinPersonName,
  personNamePartsMatch,
  personNamesMatch,
  type PersonNameParts,
} from '../../domain/person-name';
import type { KycProviderFailure, KycProviderOutcome } from '../../domain/provider';

export type KybFieldComparison = KybCheckResult['fields'][number];

// One import for an adapter's whole vocabulary.
export { unavailable } from '../../domain/kyc';

/**
 * Compares a registry answer with what the applicant typed.
 *
 * Names are compared loosely on purpose: a registry holds "ARNE LOGISTICS
 * LIMITED" where an applicant typed "Arne Logistics Ltd", and treating that as
 * a mismatch would reject the businesses that did nothing wrong. Numbers are
 * compared exactly, because there is no honest variation in an RC number.
 */
export function compareName(
  name: string,
  expected: string,
  actual: string | null,
): KybFieldComparison {
  return {
    name,
    expected,
    actual,
    matched: actual !== null && normalizeName(actual) === normalizeName(expected),
  };
}

/** A person's name: word for word and in order, with no company-suffix allowance. */
export function comparePersonName(
  name: string,
  expected: string,
  actual: string | null,
): KybFieldComparison {
  return { name, expected, actual, matched: personNamesMatch(expected, actual) };
}

/**
 * A registry name that comes by role, against the applicant's: by role when the applicant's
 * parts are known, otherwise as one ordered string. A blank registry middle name means none.
 */
export function comparePersonNameByRole(
  name: string,
  expected: { fullName: string; parts?: PersonNameParts },
  registry: { first: string | null; middle: string | null; last: string | null },
): KybFieldComparison {
  const actualParts = registry.first && registry.last
    ? { first: registry.first, middle: registry.middle?.trim() || null, last: registry.last }
    : null;
  const actual = actualParts ? joinPersonName(actualParts) : [registry.first, registry.middle, registry.last].filter(Boolean).join(' ') || null;
  if (!expected.parts || !actualParts) return comparePersonName(name, expected.fullName, actual);
  return { name, expected: expected.fullName, actual, matched: personNamePartsMatch(expected.parts, actualParts) };
}

export function compareExact(
  name: string,
  expected: string,
  actual: string | null,
): KybFieldComparison {
  return {
    name,
    expected,
    actual,
    matched:
      actual !== null &&
      actual.replace(/\s+/g, '').toUpperCase() ===
        expected.replace(/\s+/g, '').toUpperCase(),
  };
}

const COMPANY_SUFFIXES =
  /\b(limited|ltd|plc|nigeria|nig|enterprises|enterprise|company|co|and|&)\b/g;

function normalizeName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[.,'’-]/g, ' ')
    .replace(COMPANY_SUFFIXES, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A verdict from the comparisons.
 *
 * Every compared field has to agree. A registry that answered with a different
 * owner is a contradiction, not a partial pass — the whole point of asking is
 * that one disagreeing field is the fraud signal.
 */
export function verdictFrom(
  fields: KybFieldComparison[],
): 'match' | 'mismatch' {
  return fields.every((field) => field.matched) ? 'match' : 'mismatch';
}

export function describeMismatch(fields: KybFieldComparison[]): string {
  const failed = fields.filter((field) => !field.matched);
  if (failed.length === 0) return 'Every checked field matched the registry.';
  return failed
    .map(
      (field) =>
        `${field.name} is "${field.actual ?? 'missing'}" at the registry, not "${field.expected ?? ''}"`,
    )
    .join('; ');
}

export function answered(
  check: KybVerificationCheck,
  reference: string,
  provider: string,
  fields: KybFieldComparison[],
): KycProviderOutcome {
  return {
    kind: 'answered',
    result: {
      check,
      verdict: verdictFrom(fields),
      reference,
      summary: describeMismatch(fields),
      fields,
      provider,
      checkedAt: new Date(),
    },
  };
}

export function notFound(
  check: KybVerificationCheck,
  reference: string,
  provider: string,
  summary: string,
): KycProviderOutcome {
  return {
    kind: 'answered',
    result: {
      check,
      verdict: 'not_found',
      reference,
      summary,
      fields: [],
      provider,
      checkedAt: new Date(),
    },
  };
}

/** A body an adapter could read, or why it could not. */
export type HttpOutcome =
  | { kind: 'ok'; body: unknown }
  | { kind: 'failed'; reason: KycProviderFailure };

/**
 * A JSON request that fails as a value rather than as an exception.
 *
 * Mapped, not thrown: the caller must tell a timeout it should count from a 400 it should not.
 */
export async function requestJson(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<HttpOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) return { kind: 'failed', reason: failureFor(response.status) };
    const text = await response.text();
    // An empty 2xx is an answer with no record, not an outage.
    if (text.trim() === '') return { kind: 'ok', body: null };
    try {
      return { kind: 'ok', body: JSON.parse(text) as unknown };
    } catch {
      // A 2xx that is not JSON is a broken vendor, so try the next one.
      return { kind: 'failed', reason: 'http_5xx' };
    }
  } catch (error) {
    return {
      kind: 'failed',
      reason: (error as { name?: string } | null)?.name === 'AbortError' ? 'timeout' : 'network',
    };
  } finally {
    clearTimeout(timer);
  }
}

function failureFor(status: number): KycProviderFailure {
  if (status === 401 || status === 403) return 'token_error';
  if (status === 429) return 'http_429';
  if (status >= 500) return 'http_5xx';
  return 'client_error';
}

export function readString(
  source: unknown,
  ...path: string[]
): string | null {
  let current: unknown = source;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return null;
    current = (current as Record<string, unknown>)[key];
  }
  if (typeof current === 'string' && current.trim().length > 0) {
    return current.trim();
  }
  if (typeof current === 'number') return String(current);
  return null;
}
