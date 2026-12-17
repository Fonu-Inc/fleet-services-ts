import type {
  KycStoredCheckResult,
  KycSubjectType,
  KycVerification,
} from './verification';

/** What a verification's KYC switch allows: run it, hold it where it is, or pass it unchecked. */
export type KycSwitch = 'run' | 'hold' | 'pass';

/**
 * Told the final state after it is saved, never before: a listener that ran on
 * an unsaved decision could approve on an answer the sweep then overwrites.
 *
 * It must be idempotent. A failed call or an auth restart makes the sweep hand
 * the same verification over again, and the second call must reach the same
 * place as the first.
 */
export interface KycResultListener {
  readonly subjectType: KycSubjectType;
  /**
   * Asked before each attempt. hold hands the verification back unrun, its attempt not spent;
   * pass concludes it passed without calling a provider. Unset means run.
   */
  switchFor?(verification: KycVerification): Promise<KycSwitch>;
  onFinal(
    verification: KycVerification,
    results: readonly KycStoredCheckResult[],
  ): Promise<void>;
}
