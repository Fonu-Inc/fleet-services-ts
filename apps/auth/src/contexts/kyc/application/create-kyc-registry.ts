import { Logger } from '@nestjs/common';
import type { AppConfigService } from '@shared/config';
import type { KycAuditRepository } from '../domain/kyc-audit';
import { KycCircuitBreaker, type Clock, systemClock } from './circuit-breaker';
import { KycProviderRegistry, type KycLogger } from './kyc-provider-registry';
import {
  KYC_PROVIDER_REGISTRATIONS,
  type KycProviderRegistration,
  buildKycProviders,
} from '../infrastructure/kyb/provider-catalogue';

export type CreateKycRegistryOptions = {
  /** Tests replace or extend the list; production uses the catalogue. */
  registrations?: readonly KycProviderRegistration[];
  clock?: Clock;
  logger?: KycLogger;
};

/**
 * The registry, as the application uses it.
 *
 * Built once at startup from configuration, because which providers are
 * configured is a deployment fact and re-reading it per call would make an
 * outage depend on whether the secret store blinked.
 */
export function createKycRegistry(
  config: AppConfigService,
  audit: KycAuditRepository,
  options: CreateKycRegistryOptions = {},
): KycProviderRegistry {
  const clock = options.clock ?? systemClock;
  const logger = options.logger ?? new Logger(KycProviderRegistry.name);
  const registrations = options.registrations ?? KYC_PROVIDER_REGISTRATIONS;
  const providers = buildKycProviders(config, registrations);

  // Both of these are deployment mistakes that would otherwise be silent: a
  // misspelt name in KYC_PROVIDER_ORDER changes nothing anybody can see, and
  // an environment with no keys answers "unavailable" for every check, which
  // sends every application to a human. Said once, at startup.
  const known = new Set(registrations.map((registration) => registration.name));
  const unknown = config.kyc.providerOrder.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    logger.warn(
      `kyc_provider_order_unknown:${unknown.join(',')}:known=${[...known].join(',')}`,
    );
  }
  if (providers.length === 0) {
    logger.warn(
      `kyc_no_providers_configured:order=${config.kyc.providerOrder.join(',') || 'none'}`,
    );
  }

  return new KycProviderRegistry({
    providers,
    audit,
    breaker: new KycCircuitBreaker(clock),
    clock,
    logger,
  });
}
