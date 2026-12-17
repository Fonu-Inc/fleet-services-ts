import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { KycGate } from '../../../kyc-gate';
import { KycVerifications } from '@auth/kyc';
import { orFallback } from '@shared/errors';
import { errorClass, type KycVerdict, type KycVerifier, type StoredKyc } from '../domain/kyc';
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
    @Optional() @Inject(KycGate) private readonly kycGate?: KycGate,
  ) {}

  async verify(record: StoredKyc): Promise<KycVerdict> {
    // The kyc_device_partners flag switched off with kyc_pass_when_off on: accepted unchecked.
    if ((await this.kycGate?.mode('device_partners')) === 'pass') return { status: 'verified', reason: null };

    const asked = kycVerificationRequestOf(record);
    if ('review' in asked) return asked.review;

    // A failed start is left verifying: the device-partner KYC sweep starts it on its next tick.
    await orFallback(
      async () => this.verifications.kick((await this.verifications.start(asked.request)).id),
      undefined,
      (error) => this.logger.warn(`device_partner_kyc_start_failed:${record.subjectType}:${record.subjectId}:${errorClass(error)}`),
    );
    return { status: 'verifying', reason: null };
  }
}
