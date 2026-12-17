import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { orFallback } from '@shared/errors';
import { EncryptedDocumentStore } from '../../../encrypted-document-store';
import { findDocumentContradictions, readExtractedField } from '../domain/document-check';
import {
  DOCUMENT_EXTRACTOR,
  type DocumentExtraction,
  type DocumentExtractor,
} from '../domain/document-extraction';
import {
  KYB_VERIFICATION,
  type KybCheckResult,
  type KybVerification,
  type KybVerificationCheck,
  unavailable,
} from '../domain/kyc';
import {
  KYC_LEASE_MS,
  KYC_MAX_ATTEMPTS,
  KYC_RETRY_DELAYS_MINUTES,
  type CheckFailureReason,
  type KycFinalState,
  type KycStoredCheckResult,
  type KycSubjectType,
  type KycVerification,
  type KycVerificationRequest,
  assessVerification,
  assertTransition,
  auditSubjectOf,
  isFinalState,
  retryDelayMinutes,
} from '../domain/verification';
import {
  KYC_VERIFICATION_REPOSITORY,
  type KycVerificationRepository,
} from '../domain/verification-repository';
import { type Clock, KYC_CLOCK, systemClock } from './circuit-breaker';
import { checkSupport, checkTargetsFor, type CheckTarget } from './kyc-check-targets';
import type { KycSwitch } from '../domain/kyc-result-listener';
import { KycResultListeners } from './kyc-result-listeners';

/** Column widths from Migration20261208120000: a value wider than its column fails every attempt. */
const SUMMARY_MAX_LENGTH = 300;
const IDENTIFIER_MAX_LENGTH = 64;

type AttemptStep = 'claim' | 'reading_documents' | 'checking' | 'concluding';

// How soon a paused verification is looked at again when no sweep interval is configured.
const PAUSE_RECHECK_MS = 30_000;

/** Runs a verification one attempt at a time, on whichever pod claimed it. */
@Injectable()
export class KycVerifications {
  private readonly logger = new Logger(KycVerifications.name);
  private readonly clock: Clock;

  constructor(
    @Inject(KYC_VERIFICATION_REPOSITORY)
    private readonly repository: KycVerificationRepository,
    @Inject(KYB_VERIFICATION) private readonly registries: KybVerification,
    @Inject(DOCUMENT_EXTRACTOR) private readonly extractor: DocumentExtractor,
    @Inject(EncryptedDocumentStore) private readonly storage: EncryptedDocumentStore,
    @Inject(KycResultListeners) private readonly listeners: KycResultListeners,
    @Optional() @Inject(KYC_CLOCK) clock?: Clock,
    @Optional() @Inject(AppConfigService) private readonly config?: AppConfigService,
  ) {
    this.clock = clock ?? systemClock;
  }

  /** An explicit key replays its row; otherwise one live verification per subject, and a finished one is never reopened. */
  async start(
    request: KycVerificationRequest,
    key?: string,
  ): Promise<KycVerification> {
    if (key) {
      const idempotencyKey = `${request.subjectType}:${key}`;
      const replay = await this.repository.findByIdempotencyKey(idempotencyKey);
      if (replay) return replay;
      return this.create(request, idempotencyKey);
    }

    const live = await this.repository.findLiveForSubject(
      request.subjectType,
      request.subjectId,
    );
    if (live) return live;
    // A fresh key per start: the index on the live subject is what stops a second one.
    return this.create(
      request,
      `${request.subjectType}:${request.subjectId}:${randomUUID()}`,
    );
  }

  private async create(
    request: KycVerificationRequest,
    idempotencyKey: string,
  ): Promise<KycVerification> {
    try {
      return await this.repository.create(
        { ...request, id: randomUUID(), idempotencyKey },
        this.now(),
      );
    } catch (error) {
      // A unique key or the live-subject index lost a race; that row is the answer.
      const again =
        (await this.repository.findByIdempotencyKey(idempotencyKey)) ??
        (await this.repository.findLiveForSubject(
          request.subjectType,
          request.subjectId,
        ));
      if (again) return again;
      throw error;
    }
  }

  /** The newest row for a subject, whatever its state: a started subject is not started twice. */
  async latestForSubject(
    subjectType: KycSubjectType,
    subjectId: string,
  ): Promise<KycVerification | null> {
    return this.repository.findLatestForSubject(subjectType, subjectId);
  }

  /** Not awaited: a first attempt that fails is the sweep's job, never the caller's. */
  kick(id: string): void {
    void this.attempt(id).catch((error: unknown) => {
      this.logger.warn(`kyc_kick_failed:${id}:${errorName(error)}`);
    });
  }

  async attempt(id: string): Promise<void> {
    const claimed = await this.repository.claim(id, this.now(), this.leaseMs);
    if (claimed) await this.run(claimed);
  }

  /** Never throws: a failed attempt gives its lease back with the retry delay. */
  async run(claimed: KycVerification): Promise<KycVerification> {
    const lease = claimed.leaseUntil;
    // Not claimed means nothing may be written: the claim is the permission.
    if (!lease) return claimed;

    if (isFinalState(claimed.state)) return this.deliver(claimed, lease);

    // Its KYC is switched off: no provider is called. The row waits where it is, or passes unchecked like a new submission.
    const kycSwitch = await this.switchFor(claimed);
    if (kycSwitch === 'hold') return this.handBackPaused(claimed, lease);
    if (kycSwitch === 'pass') return this.passUnchecked(claimed, lease);

    let verification = claimed;
    let step: AttemptStep = 'claim';
    try {
      // Counted at the claim, so a row that keeps failing still runs out and goes to a person.
      if (verification.attempts > KYC_MAX_ATTEMPTS) {
        this.logger.warn(
          `kyc_verification_attempts_spent:${verification.id}:state=${verification.state}:attempts=${verification.attempts}`,
        );
        step = 'concluding';
        return await this.finish(verification, 'needs_review', lease);
      }
      if (this.needsDocumentRead(verification)) {
        step = 'reading_documents';
        verification = await this.moveTo(verification, 'reading_documents', lease);
        verification = await this.readDocument(verification, lease);
      }
      step = 'checking';
      verification = await this.moveTo(verification, 'checking', lease);
      const results = await this.runChecks(verification, lease);
      step = 'concluding';
      return await this.conclude(verification, results, lease);
    } catch (error) {
      if (error instanceof LeaseLostError) {
        // Another pod owns the row now; its answer is the one that counts.
        this.logger.warn(`kyc_lease_lost:${verification.id}`);
        return verification;
      }
      this.logger.warn(
        `kyc_verification_failed:${verification.id}:state=${verification.state}:attempts=${verification.attempts}:step=${step}:${errorName(error)}`,
      );
      return this.releaseAfterFailure(verification, lease);
    }
  }

  /** Read fail-closed, like the flags themselves: a switch nobody can read holds the row. */
  private async switchFor(verification: KycVerification): Promise<KycSwitch> {
    try {
      return await this.listeners.switchFor(verification);
    } catch (error) {
      this.logger.warn(`kyc_pause_check_failed:${verification.id}:${errorName(error)}`);
      return 'hold';
    }
  }

  /** Concluded passed without a provider call, as a submission made while KYC passes everyone would be. */
  private async passUnchecked(verification: KycVerification, lease: Date): Promise<KycVerification> {
    try {
      if (!(await this.repository.saveFinal(verification.id, 'passed', this.now(), lease))) return verification;
      const saved = await this.repository.findById(verification.id);
      if (!saved) return verification;
      this.logger.log(`kyc_verification_passed_unchecked:${saved.id}:${saved.subjectType}`);
      return await this.deliver(saved, lease);
    } catch (error) {
      // The lease expiry is the backstop.
      this.logger.warn(`kyc_pass_unchecked_failed:${verification.id}:${errorName(error)}`);
      return verification;
    }
  }

  /** Back to the queue untouched, the claim's attempt returned, so a long pause never spends the retry budget. */
  private async handBackPaused(verification: KycVerification, lease: Date): Promise<KycVerification> {
    const resumeAt = new Date(this.clock.now() + (this.config?.kyc.sweep.intervalMs ?? PAUSE_RECHECK_MS));
    try {
      await this.repository.handBack(verification.id, resumeAt, this.now(), lease);
    } catch (error) {
      // The lease expiry is the backstop.
      this.logger.warn(`kyc_pause_hand_back_failed:${verification.id}:${errorName(error)}`);
    }
    this.logger.debug(`kyc_verification_paused:${verification.id}:${verification.subjectType}`);
    return verification;
  }

  /** Releases with the retry delay: holding the lease stalls the row, releasing bare re-buys the registry call every tick. */
  private async releaseAfterFailure(
    verification: KycVerification,
    lease: Date,
  ): Promise<KycVerification> {
    const delay =
      retryDelayMinutes(verification.attempts) ??
      KYC_RETRY_DELAYS_MINUTES[KYC_RETRY_DELAYS_MINUTES.length - 1];
    const released = await orFallback(
      () =>
        this.repository.update(
          verification.id,
          {
            leaseUntil: null,
            nextAttemptAt: new Date(this.clock.now() + delay * 60_000),
          },
          this.now(),
          lease,
        ),
      null,
      // Most likely the database itself; the lease expiry is the backstop.
      (error) => this.logger.warn(`kyc_release_failed:${verification.id}:${errorName(error)}`),
    );
    return released ?? verification;
  }

  private get leaseMs(): number {
    return this.config?.kyc.sweep.leaseMs ?? KYC_LEASE_MS;
  }

  private needsDocumentRead(verification: KycVerification): boolean {
    // Nothing to read, nothing being decided, or the answer is already in: only an outage is read again.
    if (verification.identificationDocument === null) return false;
    if (verification.checks.length === 0) return false;
    return (
      verification.ocrOutcome === 'not_needed' ||
      verification.ocrOutcome === 'unavailable'
    );
  }

  private async readDocument(
    verification: KycVerification,
    lease: Date,
  ): Promise<KycVerification> {
    const document = verification.identificationDocument;
    if (!document) return verification;

    const extraction = await orFallback<DocumentExtraction, null>(
      async () =>
        this.extractor.extract({
          documentId: document.documentId,
          documentType: document.documentType,
          mimeType: document.mimeType,
          bytes: await this.storage.getObject(document.fileKey, 'private'),
        }),
      null,
      // Storage read only (the extractor maps its own failures); the error class only, the message can carry the file key.
      (error) => this.logger.warn(`kyc_document_fetch_failed:${verification.id}:${errorName(error)}`),
    );

    if (!extraction || extraction.outcome === 'unavailable') {
      return this.saveReading(verification, { ocrOutcome: 'unavailable' }, lease);
    }
    if (extraction.outcome === 'rejected') {
      return this.saveReading(verification, { ocrOutcome: 'unreadable' }, lease);
    }

    const read = readExtractedField(extraction, 'identification_number');
    // Wider than the column is not an identification number, it is a misread.
    const value = read && read.length <= IDENTIFIER_MAX_LENGTH ? read : null;
    if (read && !value) {
      this.logger.warn(
        `kyc_document_value_too_long:${verification.id}:length=${read.length}`,
      );
    }
    const contradictions = findDocumentContradictions(
      [
        { field: 'rc_number', claimed: verification.rcNumber },
        {
          field: 'tax_identification_number',
          claimed: verification.taxIdentificationNumber,
        },
        {
          field: 'identification_number',
          claimed: verification.identificationNumber?.value ?? null,
        },
      ],
      [extraction],
    );

    // A typed number outranks a read one, which is only used when nothing else supplied it.
    const formNumber =
      verification.identificationNumber?.source === 'form'
        ? verification.identificationNumber
        : null;

    return this.saveReading(
      verification,
      {
        ocrOutcome: value ? 'read' : 'unreadable',
        identificationNumber:
          formNumber ?? (value ? { value, source: 'ocr' } : null),
        contradiction: contradictions[0] ?? null,
      },
      lease,
    );
  }

  private async saveReading(
    verification: KycVerification,
    reading: {
      ocrOutcome: KycVerification['ocrOutcome'];
      identificationNumber?: KycVerification['identificationNumber'];
      contradiction?: string | null;
    },
    lease: Date,
  ): Promise<KycVerification> {
    return this.save(
      verification.id,
      {
        ocrOutcome: reading.ocrOutcome,
        ...(reading.identificationNumber !== undefined
          ? { identificationNumber: reading.identificationNumber }
          : {}),
        ...(reading.contradiction
          ? { contradiction: reading.contradiction.slice(0, 300) }
          : {}),
      },
      lease,
    );
  }

  private async moveTo(
    verification: KycVerification,
    state: 'reading_documents' | 'checking',
    lease: Date,
  ): Promise<KycVerification> {
    if (verification.state === state) return verification;
    assertTransition(verification.state, state);
    return this.save(verification.id, { state }, lease);
  }

  /** Any write the lease no longer covers lands nowhere, and ends the attempt. */
  private async save(
    id: string,
    update: Parameters<KycVerificationRepository['update']>[1],
    lease: Date,
  ): Promise<KycVerification> {
    const saved = await this.repository.update(id, update, this.now(), lease);
    if (!saved) throw new LeaseLostError();
    return saved;
  }

  /** Only the targets still unanswered are asked again; a clear answer is never re-bought. */
  private async runChecks(
    verification: KycVerification,
    lease: Date,
  ): Promise<KycStoredCheckResult[]> {
    const existing = await this.repository.resultsFor(verification.id);
    const fresh: KycStoredCheckResult[] = [];

    for (const check of verification.checks) {
      const answered = existing.filter(
        (result) => result.check === check && result.verdict !== 'unavailable',
      );
      const targets = checkTargetsFor(this.registries, verification, check).filter(
        (target) =>
          !answered.some((result) => result.reference === target.reference),
      );

      if (targets.length === 0) {
        const blocked = this.blockedIdentityReason(verification, check, answered.length);
        if (blocked) {
          fresh.push(this.unansweredIdentity(verification, check, blocked));
        }
        continue;
      }

      // A retry replaces the outage row instead of leaving it beside the answer.
      await this.repository.clearUnavailable(verification.id, check, lease);
      // Plates are asked together: a fleet must not multiply the attempt into a lost lease.
      fresh.push(
        ...(await Promise.all(
          targets.map((target) => this.callRegistry(verification, check, target)),
        )),
      );
    }

    if (fresh.length > 0 && !(await this.repository.saveResults(fresh, lease))) {
      throw new LeaseLostError();
    }
    return this.repository.resultsFor(verification.id);
  }

  private async callRegistry(
    verification: KycVerification,
    check: KybVerificationCheck,
    target: CheckTarget,
  ): Promise<KycStoredCheckResult> {
    // A throw here is a bug in an adapter, not an answer: it counts as no answer.
    const result = await orFallback<KybCheckResult, KybCheckResult>(
      () => target.run(),
      unavailable(check, target.reference, 'none', 'No registry could answer this check.'),
      (error) => this.logger.warn(`kyc_registry_threw:${verification.id}:${check}:${errorName(error)}`),
    );

    return {
      id: randomUUID(),
      verificationId: verification.id,
      check,
      verdict: result.verdict,
      provider: result.provider,
      reference: result.reference,
      // describeMismatch quotes both values, so a long name could overflow the column.
      summary: result.summary.slice(0, SUMMARY_MAX_LENGTH),
      failureReason:
        result.verdict === 'unavailable'
          ? result.provider === 'none'
            ? 'no_provider'
            : 'provider_unavailable'
          : null,
      checkedAt: this.now(),
    };
  }

  private blockedIdentityReason(
    verification: KycVerification,
    check: KybVerificationCheck,
    answered: number,
  ): CheckFailureReason | null {
    if (check !== 'identity' || answered > 0) return null;
    if (verification.ocrOutcome === 'unavailable') return 'extractor_unavailable';
    if (verification.ocrOutcome === 'unreadable') return 'extractor_rejected';
    return null;
  }

  private unansweredIdentity(
    verification: KycVerification,
    check: KybVerificationCheck,
    reason: CheckFailureReason,
  ): KycStoredCheckResult {
    return {
      id: randomUUID(),
      verificationId: verification.id,
      check,
      verdict: 'unavailable',
      provider: 'none',
      reference: '',
      summary:
        reason === 'extractor_unavailable'
          ? 'The identification document could not be read.'
          : 'The identification document was refused.',
      failureReason: reason,
      checkedAt: this.now(),
    };
  }

  private async conclude(
    verification: KycVerification,
    results: readonly KycStoredCheckResult[],
    lease: Date,
  ): Promise<KycVerification> {
    const assessment = assessVerification(
      verification,
      results,
      checkSupport(this.registries, verification, results),
    );
    if (assessment.kind === 'final') {
      return this.finish(verification, assessment.state, lease);
    }

    const delay = retryDelayMinutes(verification.attempts);
    if (delay === null || verification.attempts >= KYC_MAX_ATTEMPTS) {
      return this.finish(verification, 'needs_review', lease);
    }

    assertTransition(verification.state, 'waiting_to_retry');
    const updated = await this.save(
      verification.id,
      {
        state: 'waiting_to_retry',
        nextAttemptAt: new Date(this.clock.now() + delay * 60_000),
        leaseUntil: null,
      },
      lease,
    );
    this.logger.log(
      `kyc_verification_retry:${verification.id}:attempt=${verification.attempts}:delay_minutes=${delay}`,
    );
    return updated;
  }

  /** Saved first, then handed over: a listener must never see an unsaved decision. */
  private async finish(
    verification: KycVerification,
    state: KycFinalState,
    lease: Date,
  ): Promise<KycVerification> {
    if (!isFinalState(verification.state)) {
      assertTransition(verification.state, state);
    }
    // Another runner may have finished it first; then this attempt has nothing to deliver.
    if (!(await this.repository.saveFinal(verification.id, state, this.now(), lease))) {
      return verification;
    }
    const saved = await this.repository.findById(verification.id);
    if (!saved) return verification;
    this.logger.log(
      `kyc_verification_finished:${saved.id}:${saved.subjectType}:${saved.state}`,
    );
    return this.deliver(saved, lease);
  }

  private async deliver(
    saved: KycVerification,
    lease: Date,
  ): Promise<KycVerification> {
    const now = this.now();
    const delivered = await orFallback(
      async () => this.listeners.deliver(saved, await this.repository.resultsFor(saved.id)),
      false,
      (error) => this.logger.warn(`kyc_delivery_failed:${saved.id}:${errorName(error)}`),
    );

    if (!delivered) {
      // Left undelivered for a listener added later, but backed off so it is not reclaimed every tick.
      this.logger.warn(
        `kyc_not_delivered:${saved.id}:${saved.subjectType}:${saved.state}`,
      );
      const waitMinutes = Math.min(Math.max(saved.deliveryAttempts, 1), 15);
      const released = await this.repository.update(
        saved.id,
        {
          leaseUntil: null,
          nextAttemptAt: new Date(now.getTime() + waitMinutes * 60_000),
        },
        now,
        lease,
      );
      return released ?? saved;
    }

    if (!(await this.repository.markDelivered(saved.id, now, lease))) {
      return saved;
    }
    return (await this.repository.findById(saved.id)) ?? saved;
  }

  private now(): Date {
    return new Date(this.clock.now());
  }
}

class LeaseLostError extends Error {
  constructor() {
    super('the claim this attempt held is no longer ours');
    this.name = 'LeaseLostError';
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}
