import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { ObjectStorageService } from '@shared/object-storage';
import { findDocumentContradictions, readExtractedField } from '../domain/document-check';
import {
  DOCUMENT_EXTRACTOR,
  type DocumentExtraction,
  type DocumentExtractor,
} from '../domain/document-extraction';
import {
  KYB_VERIFICATION,
  type CacRegistrationQuery,
  type IdentityQuery,
  type KybCheckResult,
  type KybVerification,
  type KybVerificationCheck,
  type TaxIdentificationQuery,
  type VehicleRegistrationQuery,
  unavailable,
  KYC_IDENTIFICATION_TYPES,
} from '../domain/kyc';
import {
  KYC_LEASE_MS,
  KYC_MAX_ATTEMPTS,
  KYC_RETRY_DELAYS_MINUTES,
  type CheckFailureReason,
  type KycFinalState,
  type KycStoredCheckResult,
  type KycCheckSupport,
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
import { KycResultListeners } from './kyc-result-listeners';

type CheckTarget = {
  reference: string;
  run(): Promise<KybCheckResult>;
};

/** Column widths from Migration20261208120000: a value wider than its column fails every attempt. */
const SUMMARY_MAX_LENGTH = 300;
const IDENTIFIER_MAX_LENGTH = 64;

type AttemptStep = 'claim' | 'reading_documents' | 'checking' | 'concluding';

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
    @Inject(ObjectStorageService) private readonly storage: ObjectStorageService,
    @Inject(KycResultListeners) private readonly listeners: KycResultListeners,
    @Optional() @Inject(KYC_CLOCK) clock?: Clock,
    @Optional() @Inject(AppConfigService) private readonly config?: AppConfigService,
  ) {
    this.clock = clock ?? systemClock;
  }

  /**
   * The row for this request, starting one if there is none.
   *
   * An explicit key is a replay: that row answers, whatever state it reached.
   * Without one, a subject gets one verification at a time, and a finished one
   * is never reopened — a resubmitted application needs its own checks, not the
   * verdict from before it was changed.
   */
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

  async find(
    id: string,
  ): Promise<{
    verification: KycVerification;
    results: readonly KycStoredCheckResult[];
  } | null> {
    const verification = await this.repository.findById(id);
    if (!verification) return null;
    return {
      verification,
      results: await this.repository.resultsFor(verification.id),
    };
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

  /**
   * One attempt. Never throws: a failed attempt gives its lease back with the
   * retry delay, and the lease expiry only recovers a pod that died.
   */
  async run(claimed: KycVerification): Promise<KycVerification> {
    const lease = claimed.leaseUntil;
    // Not claimed means nothing may be written: the claim is the permission.
    if (!lease) return claimed;

    if (isFinalState(claimed.state)) return this.deliver(claimed, lease);

    let verification = claimed;
    let step: AttemptStep = 'claim';
    try {
      // Attempts are counted at the claim, so a row that keeps failing before it
      // concludes still runs out, and a person decides it instead of a loop.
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

  /**
   * Back to the sweep after the retry delay. Holding the lease would stall the
   * row for the whole lease; releasing it bare would re-run a failing row, and
   * its paid registry call, on every tick.
   */
  private async releaseAfterFailure(
    verification: KycVerification,
    lease: Date,
  ): Promise<KycVerification> {
    const delay =
      retryDelayMinutes(verification.attempts) ??
      KYC_RETRY_DELAYS_MINUTES[KYC_RETRY_DELAYS_MINUTES.length - 1];
    try {
      const released = await this.repository.update(
        verification.id,
        {
          leaseUntil: null,
          nextAttemptAt: new Date(this.clock.now() + delay * 60_000),
        },
        this.now(),
        lease,
      );
      return released ?? verification;
    } catch (error) {
      // Most likely the database itself; the lease expiry is the backstop.
      this.logger.warn(`kyc_release_failed:${verification.id}:${errorName(error)}`);
      return verification;
    }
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

    let extraction: DocumentExtraction | null = null;
    try {
      const bytes = await this.storage.getObject(document.fileKey, 'private');
      extraction = await this.extractor.extract({
        documentId: document.documentId,
        documentType: document.documentType,
        mimeType: document.mimeType,
        bytes,
      });
    } catch (error) {
      // The extractor maps its own failures to an outcome, so this is the storage read.
      // Only the error class: the message can carry the file key.
      this.logger.warn(
        `kyc_document_fetch_failed:${verification.id}:${errorName(error)}`,
      );
    }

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

  /** What could still be asked, and what already has an answer for every reference. */
  private support(
    verification: KycVerification,
    results: readonly KycStoredCheckResult[],
  ): KycCheckSupport {
    const referencesFor = (check: KybVerificationCheck) =>
      this.targetsFor(verification, check).map((target) => target.reference);

    return {
      askable: verification.checks.filter(
        (check) => referencesFor(check).length > 0,
      ),
      complete: verification.checks.filter((check) => {
        const references = referencesFor(check);
        return (
          references.length > 0 &&
          references.every((reference) =>
            results.some(
              (result) =>
                result.check === check &&
                result.reference === reference &&
                result.verdict !== 'unavailable',
            ),
          )
        );
      }),
    };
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
      const targets = this.targetsFor(verification, check).filter(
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

  private targetsFor(
    verification: KycVerification,
    check: KybVerificationCheck,
  ): CheckTarget[] {
    switch (check) {
      case 'cac_registration': {
        const rcNumber = verification.rcNumber;
        const organizationName = verification.organizationName;
        if (!rcNumber || !organizationName) return [];
        const query: CacRegistrationQuery = { rcNumber, organizationName };
        return [
          {
            reference: rcNumber,
            run: () => this.registries.verifyCacRegistration(query),
          },
        ];
      }
      case 'tax_identification': {
        const taxIdentificationNumber = verification.taxIdentificationNumber;
        const organizationName = verification.organizationName;
        if (!taxIdentificationNumber || !organizationName) return [];
        const query: TaxIdentificationQuery = {
          taxIdentificationNumber,
          organizationName,
        };
        return [
          {
            reference: taxIdentificationNumber,
            run: () => this.registries.verifyTaxIdentification(query),
          },
        ];
      }
      case 'identity': {
        const identifier = verification.identificationNumber;
        const identificationType = KYC_IDENTIFICATION_TYPES.find(
          (type) => type === verification.identificationType,
        );
        if (!identifier || !identificationType) return [];
        const query: IdentityQuery = {
          identificationType,
          identificationNumber: identifier.value,
          contactFullName: verification.contactFullName ?? '',
        };
        return [
          {
            reference: identifier.value,
            run: () => this.registries.verifyIdentity(query),
          },
        ];
      }
      case 'vehicle_registration':
        return verification.vehicles.map((vehicle) => {
          const query: VehicleRegistrationQuery = {
            registrationNumber: vehicle.registrationNumber,
            chassisNumber: vehicle.chassisNumber,
            expectedOwnerName: vehicle.expectedOwnerName,
          };
          return {
            reference: vehicle.registrationNumber,
            run: () => this.registries.verifyVehicleRegistration(query),
          };
        });
    }
  }

  private async callRegistry(
    verification: KycVerification,
    check: KybVerificationCheck,
    target: CheckTarget,
  ): Promise<KycStoredCheckResult> {
    let result: KybCheckResult;
    try {
      result = await target.run();
    } catch {
      // A throw here is a bug in an adapter, not an answer: it counts as no answer.
      result = unavailable(
        check,
        target.reference,
        'none',
        'No registry could answer this check.',
      );
    }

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
      this.support(verification, results),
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
    let delivered = false;
    try {
      delivered = await this.listeners.deliver(
        saved,
        await this.repository.resultsFor(saved.id),
      );
    } catch (error) {
      this.logger.warn(`kyc_delivery_failed:${saved.id}:${errorName(error)}`);
    }

    if (!delivered) {
      // Left undelivered so a listener added later still receives it, but backed
      // off: a subject nobody listens for must not be reclaimed every tick.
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
