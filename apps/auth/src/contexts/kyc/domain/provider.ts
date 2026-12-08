import type {
  KybCheckResult,
  KybVerificationCheck,
  KycCheckQuery,
} from './kyc';

/** A verdict is what a person sees; a failure is what the platform does next. */
export const KYC_PROVIDER_FAILURES = [
  'timeout',
  /** 5xx, or a 2xx we could not parse. */
  'http_5xx',
  /** Throttled: another vendor may answer. */
  'http_429',
  'network',
  'token_error',
  'client_error',
] as const;
export type KycProviderFailure = (typeof KYC_PROVIDER_FAILURES)[number];

/** Every provider name lives here; adding a provider starts with a new member. */
export enum KycProviderName {
  QoreId = 'qoreid',
  Dojah = 'dojah',
}

/** `client_error` is excluded: another vendor would refuse the same input. */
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

/** `supports` is routing, so it must only accept inputs the platform actually collects. */
export interface KycProvider {
  readonly name: KycProviderName;
  /** False when keys are unset, so it is never registered. */
  readonly configured: boolean;
  supports(check: KybVerificationCheck, query: KycCheckQuery): boolean;
  verify(
    check: KybVerificationCheck,
    query: KycCheckQuery,
  ): Promise<KycProviderOutcome>;
}
