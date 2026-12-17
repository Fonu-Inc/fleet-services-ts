import type {
  KycStoredCheckResult,
  KycSubjectType,
  KycVerification,
} from './verification';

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
   * True while this subject's KYC is switched off. The engine then hands the verification back
   * unrun, its attempt not spent, and picks it up where it stopped once this turns false.
   */
  paused?(verification: KycVerification): Promise<boolean>;
  onFinal(
    verification: KycVerification,
    results: readonly KycStoredCheckResult[],
  ): Promise<void>;
}
