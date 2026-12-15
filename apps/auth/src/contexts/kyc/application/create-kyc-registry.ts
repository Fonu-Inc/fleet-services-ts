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
  registrations?: readonly KycProviderRegistration[];
  clock?: Clock;
  logger?: KycLogger;
  /** Shared with the liveness check, so an outage seen by one moves the other too. */
  breaker?: KycCircuitBreaker;
};

/** Built once at startup: which providers exist is a deployment fact. */
export function createKycRegistry(
  config: AppConfigService,
  audit: KycAuditRepository,
  options: CreateKycRegistryOptions = {},
): KycProviderRegistry {
  const clock = options.clock ?? systemClock;
  const logger = options.logger ?? new Logger(KycProviderRegistry.name);
  const registrations = options.registrations ?? KYC_PROVIDER_REGISTRATIONS;
  const providers = buildKycProviders(config, registrations);

  // Warned at startup: a misspelt name or missing keys is otherwise silent.
  const known = new Set<string>(registrations.map((registration) => registration.name));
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
    breaker: options.breaker ?? new KycCircuitBreaker(clock),
    clock,
    logger,
  });
}
