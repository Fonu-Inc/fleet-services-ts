import { Logger } from '@nestjs/common';
import { orFallback } from '@shared/errors';
import { maskIdentifier } from '../domain/masking';
import type {
  CacRegistrationQuery,
  IdentityQuery,
  KybCheckResult,
  KybVerification,
  KybVerificationCheck,
  KycCheckArgs,
  TaxIdentificationQuery,
  VehicleRegistrationQuery,
} from '../domain/kyc';
import { NO_REGISTRY_FOR_CHECK, referenceOf, unavailable } from '../domain/kyc';
import type { KycAuditLog, KycAuditRepository, KycCallContext } from '../domain/kyc-audit';
import type { KycProvider, KycProviderOutcome } from '../domain/provider';
import { isFailoverReason } from '../domain/provider';
import { type Clock, type KycCircuitBreaker, systemClock } from './circuit-breaker';

export type KycLogger = Pick<Logger, 'debug' | 'log' | 'warn'>;

export type KycProviderRegistryDeps = {
  providers: readonly KycProvider[];
  audit: KycAuditRepository;
  breaker: KycCircuitBreaker;
  clock?: Clock;
  logger?: KycLogger;
};

/** Walks providers in order; an answer from any of them ends the walk. */
export class KycProviderRegistry implements KybVerification {
  private readonly clock: Clock;
  private readonly logger: KycLogger;
  /** Current lead, for switch auditing. */
  private active: string | null = null;

  constructor(private readonly deps: KycProviderRegistryDeps) {
    this.clock = deps.clock ?? systemClock;
    this.logger = deps.logger ?? new Logger(KycProviderRegistry.name);
  }

  async verifyCacRegistration(
    query: CacRegistrationQuery,
    context: KycCallContext = {},
  ): Promise<KybCheckResult> {
    return this.run(context, ['cac_registration', query]);
  }

  async verifyTaxIdentification(
    query: TaxIdentificationQuery,
    context: KycCallContext = {},
  ): Promise<KybCheckResult> {
    return this.run(context, ['tax_identification', query]);
  }

  async verifyIdentity(
    query: IdentityQuery,
    context: KycCallContext = {},
  ): Promise<KybCheckResult> {
    return this.run(context, ['identity', query]);
  }

  async verifyVehicleRegistration(
    query: VehicleRegistrationQuery,
    context: KycCallContext = {},
  ): Promise<KybCheckResult> {
    return this.run(context, ['vehicle_registration', query]);
  }

  private async run(
    context: KycCallContext,
    args: KycCheckArgs,
  ): Promise<KybCheckResult> {
    const [check] = args;
    const reference = referenceOf(...args);
    const masked = maskIdentifier(reference);
    await this.trackActiveProvider(context);

    // What a provider supports never changes, so it is logged, not audited.
    const supporting = this.deps.providers.filter((provider) => provider.supports(...args));
    if (supporting.length === 0) {
      await this.audit(context, {
        check,
        provider: 'none',
        outcome: 'skipped',
        verdict: null,
        providerReference: null,
        latencyMs: null,
        reason: 'no_provider_supports_check',
        event: 'call',
      });
      return unavailable(check, reference, 'none', NO_REGISTRY_FOR_CHECK);
    }

    const auditCall = (
      provider: KycProvider,
      outcome: KycAuditLog['outcome'],
      detail: Pick<KycAuditLog, 'verdict' | 'latencyMs' | 'reason'>,
    ) =>
      this.audit(context, {
        check,
        provider: provider.name,
        outcome,
        providerReference: masked,
        event: 'call',
        ...detail,
      });

    for (const provider of supporting) {
      if (!this.deps.breaker.allow(provider.name)) {
        await auditCall(provider, 'skipped', { verdict: null, latencyMs: null, reason: 'breaker_open' });
        this.logger.debug(`kyc_provider_skipped:${provider.name}:${check}:${masked}:breaker_open`);
        continue;
      }

      const startedAt = this.clock.now();
      const outcome = await this.call(provider, args);
      const latencyMs = this.clock.now() - startedAt;

      if (outcome.kind === 'answered') {
        this.recordSuccess(provider, check);
        await auditCall(provider, 'answered', { verdict: outcome.result.verdict, latencyMs, reason: null });
        this.logger.debug(`kyc_provider_call:${provider.name}:${check}:${masked}:${outcome.result.verdict}`);
        return outcome.result;
      }

      if (outcome.kind === 'unsupported') {
        // Nothing was asked, so nothing is counted against the provider, but a claimed trial must be given back.
        this.deps.breaker.release(provider.name);
        await auditCall(provider, 'skipped', { verdict: null, latencyMs, reason: 'unsupported' });
        continue;
      }

      await auditCall(provider, 'failed', { verdict: null, latencyMs, reason: outcome.reason });
      this.logger.debug(`kyc_provider_call:${provider.name}:${check}:${masked}:failed:${outcome.reason}`);

      // A refusal of this input is not a provider fault, and the next would refuse it too.
      if (!isFailoverReason(outcome.reason)) {
        // The provider answered, so it is up: this also closes a half-open trial.
        this.recordSuccess(provider, check);
        return unavailable(check, reference, provider.name, 'The registry refused this request.');
      }

      if (this.deps.breaker.failure(provider.name) === 'opened') {
        this.logger.warn(`kyc_breaker_opened:${provider.name}:${check}`);
      }
    }

    return unavailable(check, reference, 'none', 'No registry could answer this check.');
  }

  private recordSuccess(provider: KycProvider, check: KybVerificationCheck): void {
    if (this.deps.breaker.success(provider.name) === 'closed') {
      this.logger.log(`kyc_breaker_closed:${provider.name}:${check}`);
    }
  }

  /** An adapter must not throw: a thrown trial would never release, so it counts as a failure. */
  private async call(provider: KycProvider, args: KycCheckArgs): Promise<KycProviderOutcome> {
    return orFallback<KycProviderOutcome, KycProviderOutcome>(
      () => provider.verify(...args),
      { kind: 'failed', reason: 'network' },
      () => this.logger.warn(`kyc_provider_threw:${provider.name}:${args[0]}`),
    );
  }

  /** Only a change is audited: the first call just establishes the lead. */
  private async trackActiveProvider(context: KycCallContext): Promise<void> {
    const next = this.activeProvider();
    const previous = this.active;
    if (next === previous) return;
    this.active = next;
    if (previous === null) return;

    const reason = this.switchReason(previous, next);
    this.logger.warn(
      `kyc_provider_switched:${previous}->${next ?? 'none'}:${reason}`,
    );
    await this.audit(context, {
      check: null,
      provider: next ?? 'none',
      outcome: 'skipped',
      verdict: null,
      providerReference: null,
      latencyMs: null,
      reason,
      event: 'switch',
    });
  }

  private activeProvider(): string | null {
    return (
      this.deps.providers.find(
        (provider) => this.deps.breaker.state(provider.name) !== 'open',
      )?.name ?? null
    );
  }

  private switchReason(previous: string, next: string | null): string {
    if (next === null) return `all_breakers_open:${previous}`;
    const names: string[] = this.deps.providers.map((provider) => provider.name);
    const from = names.indexOf(previous);
    const to = names.indexOf(next);
    if (from === -1) return `provider_removed:${previous}`;
    return to > from ? `breaker_open:${previous}` : `breaker_closed:${previous}`;
  }

  /** Logged, never thrown: the trail must never fail an applicant's check. */
  private async audit(
    context: KycCallContext,
    entry: Omit<KycAuditLog, 'verificationId' | 'subjectType' | 'subjectId'>,
  ): Promise<void> {
    await orFallback(
      () =>
        this.deps.audit.append({
          ...entry,
          verificationId: context.verificationId ?? null,
          subjectType: context.subjectType ?? null,
          subjectId: context.subjectId ?? null,
        }),
      undefined,
      () => this.logger.warn(`kyc_audit_write_failed:${entry.event}:${entry.provider}:${entry.check ?? 'none'}`),
    );
  }
}
