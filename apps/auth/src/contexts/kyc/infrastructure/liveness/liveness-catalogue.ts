import type { AppConfigService } from '@shared/config';
import type { LivenessProvider } from '../../domain/liveness';
import { DojahLivenessAdapter } from './dojah-liveness.adapter';
import { QoreIdLivenessAdapter } from './qoreid-liveness.adapter';

/** Configured liveness providers, in KYC_PROVIDER_ORDER, unlisted ones last. */
export function buildLivenessProviders(config: AppConfigService): LivenessProvider[] {
  const order = config.kyc.providerOrder;
  const rank = (name: string) => (order.includes(name) ? order.indexOf(name) : order.length);
  return [new QoreIdLivenessAdapter(config), new DojahLivenessAdapter(config)]
    .filter((provider) => provider.configured)
    .sort((left, right) => rank(left.name) - rank(right.name));
}
