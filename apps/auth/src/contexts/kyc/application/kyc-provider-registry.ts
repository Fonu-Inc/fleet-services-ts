import { Logger } from '@nestjs/common';
import { maskIdentifier } from '../domain/masking';
import type {
  CacRegistrationQuery,
  IdentityQuery,
  KybCheckResult,
  KybVerification,
  KybVerificationCheck,
  KycCheckQuery,
  TaxIdentificationQuery,
  VehicleRegistrationQuery,
} from '../domain/kyc';
import { referenceOf, unavailable } from '../domain/kyc';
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
    return this.run('cac_registration', query, context);
  }

  async verifyTaxIdentification(
    query: TaxIdentificationQuery,
    context: KycCallContext = {},
  ): Promise<KybCheckResult> {
    return this.run('tax_identification', query, context);
  }

  async verifyIdentity(
    query: IdentityQuery,
    context: KycCallContext = {},
  ): Promise<KybCheckResult> {
    return this.run('identity', query, context);
  }

  async verifyVehicleRegistration(
    query: VehicleRegistrationQuery,
    context: KycCallContext = {},
  ): Promise<KybCheckResult> {
    return this.run('vehicle_registration', query, context);
  }

  private async run(
    check: KybVerificationCheck,
    query: KycCheckQuery,
    context: KycCallContext,
  ): Promise<KybCheckResult> {
    const reference = referenceOf(check, query);
    await this.trackActiveProvider(context);

    const supporting: KycProvider[] = [];
    for (const provider of this.deps.providers) {
      if (provider.supports(check, query)) {
        supporting.push(provider);
        continue;
      }
      await this.audit(context, {
        check,
        provider: provider.name,
        outcome: 'skipped',
        verdict: null,
        providerReference: maskIdentifier(reference),
        latencyMs: null,
        reason: 'unsupported',
        event: 'call',
      });
    }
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
      return unavailable(
        check,
        reference,
        'none',
        'No registry is configured for this check.',
      );
    }

    for (const provider of supporting) {
      if (!this.deps.breaker.allow(provider.name)) {
        await this.audit(context, {
          check,
          provider: provider.name,
          outcome: 'skipped',
          verdict: null,
          providerReference: maskIdentifier(reference),
          latencyMs: null,
          reason: 'breaker_open',
          event: 'call',
        });
        this.logger.debug(
          `kyc_provider_skipped:${provider.name}:${check}:${maskIdentifier(reference)}:breaker_open`,
        );
        continue;
      }

      const startedAt = this.clock.now();
      const outcome = await this.call(provider, check, query);
      const latencyMs = this.clock.now() - startedAt;

      if (outcome.kind === 'answered') {
        if (this.deps.breaker.success(provider.name) === 'closed') {
          this.logger.log(`kyc_breaker_closed:${provider.name}:${check}`);
        }
        await this.audit(context, {
          check,
          provider: provider.name,
          outcome: 'answered',
          verdict: outcome.result.verdict,
          providerReference: maskIdentifier(outcome.result.reference),
          latencyMs,
          reason: null,
          event: 'call',
        });
        this.logger.debug(
          `kyc_provider_call:${provider.name}:${check}:${maskIdentifier(reference)}:${outcome.result.verdict}`,
        );
        return outcome.result;
      }

      if (outcome.kind === 'unsupported') {
        // Nothing was asked, so nothing is counted against the provider, but a claimed trial must be given back.
        this.deps.breaker.release(provider.name);
        await this.audit(context, {
          check,
          provider: provider.name,
          outcome: 'skipped',
          verdict: null,
          providerReference: maskIdentifier(reference),
          latencyMs,
          reason: 'unsupported',
          event: 'call',
        });
        continue;
      }

      await this.audit(context, {
        check,
        provider: provider.name,
        outcome: 'failed',
        verdict: null,
        providerReference: maskIdentifier(reference),
        latencyMs,
        reason: outcome.reason,
        event: 'call',
      });
      this.logger.debug(
        `kyc_provider_call:${provider.name}:${check}:${maskIdentifier(reference)}:failed:${outcome.reason}`,
      );

      // A refusal of this input is not a provider fault, and the next would refuse it too.
      if (!isFailoverReason(outcome.reason)) {
        // The provider answered, so it is up: this also closes a half-open trial.
        if (this.deps.breaker.success(provider.name) === 'closed') {
          this.logger.log(`kyc_breaker_closed:${provider.name}:${check}`);
        }
        return unavailable(
          check,
          reference,
          provider.name,
          'The registry refused this request.',
        );
      }

      if (this.deps.breaker.failure(provider.name) === 'opened') {
        this.logger.warn(`kyc_breaker_opened:${provider.name}:${check}`);
      }
    }

    return unavailable(
      check,
      reference,
      'none',
      'No registry could answer this check.',
    );
  }

  /** An adapter must not throw: a thrown trial would never release, so it counts as a failure. */
  private async call(
    provider: KycProvider,
    check: KybVerificationCheck,
    query: KycCheckQuery,
  ): Promise<KycProviderOutcome> {
    try {
      return await provider.verify(check, query);
    } catch {
      this.logger.warn(`kyc_provider_threw:${provider.name}:${check}`);
      return { kind: 'failed', reason: 'network' };
    }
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

  /** Swallowed and logged: the trail must never fail an applicant's check. */
  private async audit(
    context: KycCallContext,
    entry: Omit<KycAuditLog, 'verificationId' | 'subjectType' | 'subjectId'>,
  ): Promise<void> {
    try {
      await this.deps.audit.append({
        ...entry,
        verificationId: context.verificationId ?? null,
        subjectType: context.subjectType ?? null,
        subjectId: context.subjectId ?? null,
      });
    } catch {
      this.logger.warn(
        `kyc_audit_write_failed:${entry.event}:${entry.provider}:${entry.check ?? 'none'}`,
      );
    }
  }
}
