import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { KycVerifications } from '@auth/kyc';
import type { KycVerdict, KycVerifier, StoredKyc } from '../domain/kyc';
import { kycVerificationRequestOf } from '../application/kyc-verification-request';

/**
 * Hands a submitted KYC to the verification engine and answers `verifying`.
 *
 * The decision arrives later through DevicePartnerKycListener. Submit never
 * waits on a registry, and an outage is retried by the engine instead of
 * going straight to a person.
 */
@Injectable()
export class EngineKycVerifier implements KycVerifier {
  private readonly logger = new Logger(EngineKycVerifier.name);

  constructor(
    @Inject(KycVerifications) private readonly verifications: KycVerifications,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async verify(record: StoredKyc): Promise<KycVerdict> {
    // Test environments only: accepted unchecked, as before.
    if (!this.config.kyc.devicePartnerChecksEnabled) return { status: 'verified', reason: null };

    const asked = kycVerificationRequestOf(record);
    if ('review' in asked) return asked.review;

    try {
      const verification = await this.verifications.start(asked.request);
      this.verifications.kick(verification.id);
    } catch (error) {
      // Left verifying: the device-partner KYC sweep starts it on its next tick.
      this.logger.warn(
        `device_partner_kyc_start_failed:${record.subjectType}:${record.subjectId}:${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
    return { status: 'verifying', reason: null };
  }
}
