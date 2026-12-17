import { Inject, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import type { KycSwitch } from '@auth/kyc';
import { FeatureFlagsService } from './feature-flags.service';

export type KycAudience = 'owner_operator' | 'enterprise' | 'device_partners';

export const KYC_FLAGS: Record<KycAudience, string> = {
  owner_operator: 'kyc_owner_operator',
  enterprise: 'kyc_enterprise',
  device_partners: 'kyc_device_partners',
};

/** The admin's platform switch for what a KYC flag that is off means: on passes everyone unchecked. */
export const KYC_PASS_WHEN_OFF_FLAG = 'kyc_pass_when_off';

/** checks: verify as usual. pass: clear unchecked. unavailable: refuse, try again later. */
export type KycMode = 'checks' | 'pass' | 'unavailable';

/** A 503 every controller passes through as it is. */
export class KycUnavailableError extends ServiceUnavailableException {
  readonly code = 'kyc_unavailable';

  constructor() {
    super({ message: 'Verification is unavailable right now. Please try again later.', code: 'kyc_unavailable' });
    this.name = 'KycUnavailableError';
  }
}

/** What a queued verification does under each mode: checks run, pass concludes unchecked, unavailable waits. */
export function kycSwitchOf(mode: KycMode): KycSwitch {
  if (mode === 'checks') return 'run';
  return mode === 'pass' ? 'pass' : 'hold';
}

/** What a switched-off KYC flag means here: the kyc_pass_when_off flag picks pass or unavailable. */
@Injectable()
export class KycGate {
  constructor(@Optional() @Inject(FeatureFlagsService) private readonly flags?: FeatureFlagsService) {}

  async mode(audience: KycAudience): Promise<KycMode> {
    if (!this.flags || (await this.flags.isOn(KYC_FLAGS[audience]))) return 'checks';
    return (await this.flags.isOn(KYC_PASS_WHEN_OFF_FLAG)) ? 'pass' : 'unavailable';
  }

  async assertAvailable(audience: KycAudience): Promise<void> {
    if ((await this.mode(audience)) === 'unavailable') throw new KycUnavailableError();
  }
}
