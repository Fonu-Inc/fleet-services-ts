import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  KycResultListeners,
  KycVerifications,
  type KycResultListener,
  type KycStoredCheckResult,
  type KycVerification,
} from '@auth/kyc';
import { INSTALLER_REPOSITORY, type InstallerRepository } from '@auth/installation/domain/installer.repository';
import type { KycSubject } from '../domain/kyc';
import { DevicePartnerRepository } from '../infrastructure/device-partner.repository';
import { applyVerifiedInstallerKyc } from './installer-kyc.use-cases';
import { askedFor, kycVerdictOf, kycVerificationRequestOf } from './kyc-verification-request';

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
      };
      listeners.register(listener);
    }
  }

  async onFinal(
    subject: KycSubject,
    verification: KycVerification,
    results: readonly KycStoredCheckResult[],
  ): Promise<void> {
    // No database means no partners, so there is nothing to update.
    if (!this.repo.enabled) return;
    const record = await this.repo.kyc(subject, verification.subjectId);
    if (record.status !== 'verifying') {
      // A hand-back retried after the verdict landed: finish the installer's side, which may be what failed.
      // Repeatable: it writes the record's current area and skills.
      if (subject === 'installer' && record.status === 'verified') {
        await applyVerifiedInstallerKyc(this.installers, record);
      }
      return;
    }

    const asked = kycVerificationRequestOf(record);
    if ('request' in asked && !askedFor(asked.request, verification)) {
      // Edited while the check ran: this answer is about the old details, so ask again.
      const fresh = await this.verifications.start(asked.request);
      this.verifications.kick(fresh.id);
      this.logger.log(`device_partner_kyc_rechecked:${subject}:${verification.subjectId}`);
      return;
    }

    const verdict = 'review' in asked ? asked.review : kycVerdictOf(verification, results);
    const now = new Date();
    const settled = await this.repo.settleKyc(subject, verification.subjectId, verdict, now);
    if (!settled) return;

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
  }
}
