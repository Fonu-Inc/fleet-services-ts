import type {
  KybCheckResult,
  KybVerificationCheck,
  KycCheckQuery,
} from './kyc';

/**
 * Why a provider did not produce an answer.
 *
 * Kept apart from the verdict because the two mean different things: a verdict
 * is what a person is shown, a failure is what the platform does next. Only a
 * failure says whether asking somebody else could help.
 */
export const KYC_PROVIDER_FAILURES = [
  /** The call was cut off at the provider timeout. */
  'timeout',
  /** The provider answered 5xx, or answered 2xx with something unparseable. */
  'http_5xx',
  /** Rate limited. A second provider is not the culprit, but the applicant is waiting. */
  'http_429',
  /** No response at all: DNS, refused connection, TLS, reset. */
  'network',
  /** Credentials or a token were refused, so nothing was asked. */
  'token_error',
  /** Any other 4xx: this provider will not answer this input. */
  'client_error',
] as const;
export type KycProviderFailure = (typeof KYC_PROVIDER_FAILURES)[number];

/**
 * The failures worth asking a second provider about.
 *
 * `client_error` is deliberately absent: a provider that refuses this input as
 * malformed will refuse it for every input of that shape, so spending another
 * vendor's credit on it buys nothing and counting it against the breaker would
 * take a healthy provider out of service over one bad application.
 */
export const FAILOVER_REASONS: readonly KycProviderFailure[] = [
  'timeout',
  'http_5xx',
  'http_429',
  'network',
  'token_error',
];

export function isFailoverReason(reason: KycProviderFailure): boolean {
  return FAILOVER_REASONS.includes(reason);
}

export type KycProviderOutcome =
  | { kind: 'answered'; result: KybCheckResult }
  | { kind: 'failed'; reason: KycProviderFailure }
  | { kind: 'unsupported' };

/**
 * One registry vendor.
 *
 * `supports` is the routing decision and therefore has to be honest about what
 * the platform can actually send: an endpoint that needs a date of birth the
 * applicant never supplies is not supported, because inventing one would ask
 * the registry about somebody else.
 */
export interface KycProvider {
  readonly name: string;
  /** False when its credentials are unset, so it is not registered at all. */
  readonly configured: boolean;
  supports(check: KybVerificationCheck, query: KycCheckQuery): boolean;
  verify(
    check: KybVerificationCheck,
    query: KycCheckQuery,
  ): Promise<KycProviderOutcome>;
}
