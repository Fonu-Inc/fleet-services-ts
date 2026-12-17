import { Injectable } from '@nestjs/common';
import type { KycResultListener } from '../domain/kyc-result-listener';
import type {
  KycStoredCheckResult,
  KycSubjectType,
  KycVerification,
} from '../domain/verification';

/** Listeners register themselves, so a new subject type needs no change here. */
@Injectable()
export class KycResultListeners {
  private readonly bySubject = new Map<KycSubjectType, KycResultListener[]>();

  register(listener: KycResultListener): void {
    const listeners = this.bySubject.get(listener.subjectType) ?? [];
    if (!listeners.includes(listener)) listeners.push(listener);
    this.bySubject.set(listener.subjectType, listeners);
  }

  for(subjectType: KycSubjectType): readonly KycResultListener[] {
    return this.bySubject.get(subjectType) ?? [];
  }

  /** True when any listener for the subject says its KYC is switched off. */
  async paused(verification: KycVerification): Promise<boolean> {
    for (const listener of this.for(verification.subjectType)) {
      if (await listener.paused?.(verification)) return true;
    }
    return false;
  }

  /** False when nobody is listening, which is not the same as a delivered result. */
  async deliver(
    verification: KycVerification,
    results: readonly KycStoredCheckResult[],
  ): Promise<boolean> {
    const listeners = this.for(verification.subjectType);
    if (listeners.length === 0) return false;
    for (const listener of listeners) {
      await listener.onFinal(verification, results);
    }
    return true;
  }
}
