import type { AppConfigService } from '@shared/config';
import { type KycProvider, KycProviderName } from '../../domain/provider';
import { DojahKybAdapter } from './dojah-kyb.adapter';
import { QoreIdKybAdapter } from './qoreid-kyb.adapter';

export type KycProviderRegistration = {
  name: KycProviderName;
  create(config: AppConfigService): KycProvider;
};

/** Add a provider with one line here; unset keys mean it is never registered. */
export const KYC_PROVIDER_REGISTRATIONS: readonly KycProviderRegistration[] = [
  { name: KycProviderName.QoreId, create: (config) => new QoreIdKybAdapter(config) },
  { name: KycProviderName.Dojah, create: (config) => new DojahKybAdapter(config) },
];

/** Listed names first, then unlisted registrations in declaration order; no order means declaration order. */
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
