import type { AppConfigService } from '@shared/config';
import type { KycProvider } from '../../domain/provider';
import { DojahKybAdapter } from './dojah-kyb.adapter';
import { QoreIdKybAdapter } from './qoreid-kyb.adapter';

export type KycProviderRegistration = {
  name: string;
  create(config: AppConfigService): KycProvider;
};

/**
 * The providers this build knows about.
 *
 * Adding one is a new adapter and one line here. The registry, the breaker and
 * the audit trail take the list, so nothing else has to learn the name.
 *
 * A provider whose keys are unset is dropped by `buildKycProviders` rather than
 * registered and failing on every call: an environment with one vendor should
 * not spend an outage's worth of timeouts discovering the other is absent.
 */
export const KYC_PROVIDER_REGISTRATIONS: readonly KycProviderRegistration[] = [
  { name: 'qoreid', create: (config) => new QoreIdKybAdapter(config) },
  { name: 'dojah', create: (config) => new DojahKybAdapter(config) },
];

/**
 * The registered providers in KYC_PROVIDER_ORDER order.
 *
 * A name in the order list that no registration answers is ignored; a
 * registered provider the list does not mention follows the listed ones, in
 * declaration order. That way a new registration works without an env change,
 * and the order only has to name what is being promoted.
 */
export function buildKycProviders(
  config: AppConfigService,
  registrations: readonly KycProviderRegistration[] = KYC_PROVIDER_REGISTRATIONS,
): KycProvider[] {
  const configured = registrations
    .map((registration) => registration.create(config))
    .filter((provider) => provider.configured);

  const order = config.kyc.providerOrder;
  const rank = (name: string): number => {
    const at = order.indexOf(name);
    return at === -1 ? order.length : at;
  };

  return [...configured].sort((left, right) => rank(left.name) - rank(right.name));
}
