import { Inject, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import type { KycSwitch } from '@auth/kyc';
import { FeatureFlagsService } from './feature-flags.service';

export type KycAudience = 'owner_operator' | 'enterprise' | 'device_partners';

export const KYC_FLAGS: Record<KycAudience, string> = {
  owner_operator: 'kyc_owner_operator',
  enterprise: 'kyc_enterprise',
  device_partners: 'kyc_device_partners',
};

/** checks: verify as usual. pass: clear unchecked, because the main kyc flag or the audience's flag is off. */
export type KycMode = 'checks' | 'pass';

/** A 503 every controller passes through as it is. */
export class KycUnavailableError extends ServiceUnavailableException {
  readonly code = 'kyc_unavailable';

  constructor() {
    super({ message: 'Verification is unavailable right now. Please try again later.', code: 'kyc_unavailable' });
    this.name = 'KycUnavailableError';
  }
}

/** What a queued verification does under each mode. */
export function kycSwitchOf(mode: KycMode): KycSwitch {
  return mode === 'checks' ? 'run' : 'pass';
}

/** The audience flags require the main kyc flag, so either one off passes that audience. */
@Injectable()
export class KycGate {
  constructor(@Optional() @Inject(FeatureFlagsService) private readonly flags?: FeatureFlagsService) {}

  async mode(audience: KycAudience): Promise<KycMode> {
    if (!this.flags || (await this.flags.isOn(KYC_FLAGS[audience]))) return 'checks';
    return 'pass';
  }
}
