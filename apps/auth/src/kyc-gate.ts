import { Inject, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { FeatureFlagsService } from './feature-flags.service';

export type KycAudience = 'owner_operator' | 'enterprise' | 'device_partners';

export const KYC_FLAGS: Record<KycAudience, string> = {
  owner_operator: 'kyc_owner_operator',
  enterprise: 'kyc_enterprise',
  device_partners: 'kyc_device_partners',
};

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

/** What a switched-off KYC flag means here: KYC_WHEN_OFF picks pass (dev) or unavailable (prod). */
@Injectable()
export class KycGate {
  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Optional() @Inject(FeatureFlagsService) private readonly flags?: FeatureFlagsService,
  ) {}

  async mode(audience: KycAudience): Promise<KycMode> {
    if (!this.flags || (await this.flags.isOn(KYC_FLAGS[audience]))) return 'checks';
    return this.config.kyc.whenOff === 'pass' ? 'pass' : 'unavailable';
  }

  async assertAvailable(audience: KycAudience): Promise<void> {
    if ((await this.mode(audience)) === 'unavailable') throw new KycUnavailableError();
  }
}
