import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  KycResultListeners,
  KycVerifications,
  type KycResultListener,
  type KycStoredCheckResult,
  type KycSwitch,
  type KycVerification,
} from '@auth/kyc';
import { INSTALLER_REPOSITORY, type InstallerRepository } from '@auth/installation/domain/installer.repository';
import type { KycSubject } from '../domain/kyc';
import { DevicePartnerRepository } from '../infrastructure/device-partner.repository';
import { KycGate, kycSwitchOf } from '../../../kyc-gate';
import { applyVerifiedInstallerKyc } from './installer-kyc.use-cases';
import { askedFor, kycVerdictOf, kycVerificationRequestOf } from './kyc-verification-request';
import { withDocumentChecks } from './kyc-document-checks';

/**
 * Turns a finished verification into the partner's or installer's KYC status.
 *
 * Repeatable: the engine hands a result over again after a failure or a
 * restart, and only a record still `verifying` is ever moved, so a second call
 * changes nothing and an admin's decision is never overwritten.
 */
@Injectable()
export class DevicePartnerKycListener {
  private readonly logger = new Logger(DevicePartnerKycListener.name);

  constructor(
    @Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository,
    @Inject(KycVerifications) private readonly verifications: KycVerifications,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(KycResultListeners) listeners: KycResultListeners,
  ) {
    for (const subjectType of ['partner', 'installer'] as const) {
      const listener: KycResultListener = {
        subjectType,
        onFinal: (verification, results) => this.onFinal(subjectType, verification, results),
        switchFor: () => this.switchFor(),
      };
      listeners.register(listener);
    }
  }

  @Optional() @Inject(KycGate) private readonly kycGate?: KycGate;

  /** Both subject types answer to the one kyc_device_partners flag. */
  async switchFor(): Promise<KycSwitch> {
    return kycSwitchOf((await this.kycGate?.mode('device_partners')) ?? 'checks');
  }

  async onFinal(
    subject: KycSubject,
    verification: KycVerification,
    results: readonly KycStoredCheckResult[],
  ): Promise<void> {
    // No database means no partners, so there is nothing to update.
    if (!this.repo.enabled) return;
    // Each pass reads the record again. Past three, the hand-back fails and the engine retries it later.
    for (let pass = 0; pass < 3; pass += 1) {
      if (await this.applyOnce(subject, verification, results)) return;
    }
    throw new Error('the KYC record kept changing while its verdict was applied');
  }

  /** True when done; false when the record changed after it was read, so it has to be read again. */
  private async applyOnce(
    subject: KycSubject,
    verification: KycVerification,
    results: readonly KycStoredCheckResult[],
  ): Promise<boolean> {
    const record = await this.repo.kyc(subject, verification.subjectId);
    if (record.status !== 'verifying') {
      // A hand-back retried after the verdict landed: finish the installer's side, which may be what failed.
      // Repeatable: it writes the record's current area and skills.
      if (subject === 'installer' && record.status === 'verified') {
        await applyVerifiedInstallerKyc(this.installers, record);
      }
      return true;
    }

    const asked = kycVerificationRequestOf(record);
    if ('request' in asked && !askedFor(asked.request, verification)) {
      // Edited while the check ran: this answer is about the old details, so ask again.
      const fresh = await this.verifications.start(asked.request);
      this.verifications.kick(fresh.id);
      this.logger.log(`device_partner_kyc_rechecked:${subject}:${verification.subjectId}`);
      return true;
    }

    // The documents were judged at submit and stored on the record; they can still hold an approval for a person.
    const verdict = withDocumentChecks('review' in asked ? asked.review : kycVerdictOf(verification, results), record.checks);
    const now = new Date();
    // Only over the record this answer was judged against: an edit or an upload since then sends it round again.
    const settled = await this.repo.settleKyc(subject, verification.subjectId, verdict, now, record.updatedAt);
    if (!settled) return false;

    this.logger.log(`device_partner_kyc_settled:${subject}:${verification.subjectId}:${verdict.status}`);
    if (subject === 'installer' && verdict.status === 'verified') {
      await applyVerifiedInstallerKyc(this.installers, {
        ...record,
        status: 'verified',
        verifiedAt: now,
        decisionReason: null,
        updatedAt: now,
      });
    }
    return true;
  }
}
