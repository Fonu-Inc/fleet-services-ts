import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EncryptedDocumentStore } from '../../../apps/auth/src/encrypted-document-store';
import { KycResultListeners } from '@auth/kyc/application/kyc-result-listeners';
import { KycVerifications } from '@auth/kyc/application/kyc-verifications';
import type {
  DocumentExtraction,
  DocumentExtractor,
} from '@auth/kyc/domain/document-extraction';
import type {
  KybCheckResult,
  KybVerdict,
  KybVerification,
  KybVerificationCheck,
} from '@auth/kyc/domain/kyc';
import type { KycResultListener } from '@auth/kyc/domain/kyc-result-listener';
import {
  isFinalState,
  type KycDocumentReference,
  type KycStoredCheckResult,
  type KycVerification,
  type KycVerificationRequest,
  type KycVerificationState,
} from '@auth/kyc/domain/verification';
import { InMemoryKycVerificationRepository } from '@auth/kyc/infrastructure/persistence/in-memory-kyc-verification.repository';

const NOW = new Date('2026-12-08T10:00:00Z');
const MINUTE = 60_000;

const DOCUMENT: KycDocumentReference = {
  documentId: 'document-1',
  fileKey: 'private/kyc/document-1',
  mimeType: 'image/jpeg',
  documentType: 'identification_card',
};

const IDENTITY_REQUEST: KycVerificationRequest = {
  subjectType: 'onboarding_application',
  subjectId: 'application-1',
  checks: ['identity'],
  contactFullName: 'Ada Obi',
  identificationType: 'nin',
  identificationDocument: DOCUMENT,
};

function extraction(
  fields: DocumentExtraction['fields'],
  outcome: DocumentExtraction['outcome'] = 'extracted',
): DocumentExtraction {
  return {
    documentId: DOCUMENT.documentId,
    documentType: DOCUMENT.documentType,
    outcome,
    fields,
    engine: 'doc-extractor',
    engineVersion: '1',
    extractedAt: NOW,
  };
}

function readNumber(value: string, confidence = 0.95): DocumentExtraction['fields'] {
  return [{ field: 'identification_number', value, confidence }];
}

/** Lets fire-and-forget work finish, without waiting on a clock. */
async function settle(done: () => boolean): Promise<void> {
  for (let ticks = 0; ticks < 50 && !done(); ticks += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

describe('verification engine', () => {
  let repository: InMemoryKycVerificationRepository;
  let listeners: KycResultListeners;
  let verdicts: Partial<Record<KybVerificationCheck, KybVerdict>>;
  let calls: KybVerificationCheck[];
  let extractorResult: DocumentExtraction;
  let storageResult: Buffer | Error;
  let clock: number;
  let hold: Promise<void> | null;
  let called: (() => void) | null;
  let summaryText: string | undefined;
  let delivered: Array<{
    state: KycVerificationState;
    results: readonly KycStoredCheckResult[];
  }>;

  const extract = vi.fn();
  const getObject = vi.fn();

  /** A provider call the test can hold open, standing in for one that is slow. */
  async function gated(result: KybCheckResult): Promise<KybCheckResult> {
    called?.();
    const pending = hold;
    if (pending) await pending;
    return result;
  }

  function engine(): KycVerifications {
    const registry: KybVerification = {
      verifyCacRegistration: async (query) =>
        gated(answer('cac_registration', query.rcNumber)),
      verifyTaxIdentification: async (query) =>
        gated(answer('tax_identification', query.taxIdentificationNumber)),
      verifyIdentity: async (query) =>
        gated(answer('identity', query.identificationNumber)),
      verifyVehicleRegistration: async (query) =>
        gated(answer('vehicle_registration', query.registrationNumber)),
    };

    function answer(check: KybVerificationCheck, reference: string): KybCheckResult {
      calls.push(check);
      const verdict = verdicts[check] ?? 'match';
      return {
        check,
        verdict,
        provider: verdict === 'unavailable' ? 'none' : 'qoreid',
        reference,
        summary:
          summaryText ??
          (verdict === 'unavailable' ? 'No registry is configured.' : 'Answered.'),
        fields: [],
        checkedAt: new Date(clock),
      };
    }

    const extractor: DocumentExtractor = { extract };
    return new KycVerifications(
      repository,
      registry,
      extractor,
      { getObject } as unknown as EncryptedDocumentStore,
      listeners,
      { now: () => clock },
    );
  }

  async function start(
    request: KycVerificationRequest = IDENTITY_REQUEST,
  ): Promise<KycVerification> {
    return engine().start(request);
  }

  /** One attempt, the way a sweep makes it: claim first, then run. */
  async function attempt(): Promise<KycVerification> {
    const [claimed] = await repository.claimDue(new Date(clock), 10, 120_000);
    expect(claimed).toBeDefined();
    return engine().run(claimed);
  }

  function listening(listener: KycResultListener): KycResultListener {
    listeners.register(listener);
    return listener;
  }

  beforeEach(() => {
    repository = new InMemoryKycVerificationRepository();
    listeners = new KycResultListeners();
    verdicts = {};
    calls = [];
    clock = NOW.getTime();
    hold = null;
    called = null;
    delivered = [];
    summaryText = undefined;
    extractorResult = extraction(readNumber('12345678901'));
    storageResult = Buffer.from('image');
    extract.mockReset().mockImplementation(async () => extractorResult);
    getObject.mockReset().mockImplementation(async () => {
      if (storageResult instanceof Error) throw storageResult;
      return storageResult;
    });
  });

  it('reads a missing number off the document and passes on the registry answer', async () => {
    listening({
      subjectType: 'onboarding_application',
      onFinal: async (verification, results) => {
        delivered.push({ state: verification.state, results });
      },
    });

    const created = await start();
    const finished = await attempt();

    expect(getObject).toHaveBeenCalledWith(DOCUMENT.fileKey, 'private');
    expect(finished.state).toBe('passed');
    expect(finished.identificationNumber).toEqual({
      value: '12345678901',
      source: 'ocr',
    });
    expect(finished.ocrOutcome).toBe('read');
    expect(delivered).toHaveLength(1);
    expect(delivered[0].state).toBe('passed');
    expect(delivered[0].results).toHaveLength(1);
    expect(await repository.findById(created.id)).toMatchObject({
      deliveredAt: expect.any(Date),
    });
  });

  it('reads once for a contradiction but keeps the typed number', async () => {
    extractorResult = extraction(readNumber('10987654321'));

    const created = await start({
      ...IDENTITY_REQUEST,
      identificationNumber: ' 10987654321 ',
    });
    clock += MINUTE;
    const finished = await attempt();

    expect(extract).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['identity']);
    expect(finished.identificationNumber).toEqual({
      value: ' 10987654321 ',
      source: 'form',
    });
    expect(finished.contradiction).toBeNull();

    // A second attempt never buys the same reading twice.
    clock += MINUTE;
    await attempt();
    expect(extract).toHaveBeenCalledTimes(1);
    expect((await repository.findById(created.id))?.ocrOutcome).toBe('read');
  });

  it('retries an extractor outage instead of rejecting the application', async () => {
    extractorResult = extraction([], 'unavailable');

    await start();
    const first = await attempt();

    expect(first.state).toBe('waiting_to_retry');
    expect(first.ocrOutcome).toBe('unavailable');
    expect(first.nextAttemptAt).toEqual(new Date(NOW.getTime() + MINUTE));
    const results = await repository.resultsFor(first.id);
    expect(results).toEqual([
      expect.objectContaining({
        check: 'identity',
        verdict: 'unavailable',
        failureReason: 'extractor_unavailable',
      }),
    ]);
  });

  it('treats an unreadable document as review, not an outage', async () => {
    extractorResult = extraction([], 'rejected');

    await start();
    const finished = await attempt();

    expect(finished.state).toBe('needs_review');
    expect(finished.ocrOutcome).toBe('unreadable');
    expect(finished.finalStateSavedAt).not.toBeNull();
  });

  it('retries when the document cannot be fetched at all', async () => {
    storageResult = new Error('s3 down');

    await start();
    const first = await attempt();

    expect(first.state).toBe('waiting_to_retry');
    expect(first.ocrOutcome).toBe('unavailable');
  });

  it('blocks approval when the document contradicts the form', async () => {
    const request = {
      ...IDENTITY_REQUEST,
      rcNumber: 'RC-1234567',
      checks: ['cac_registration', 'identity'] as KybVerificationCheck[],
      organizationName: 'Truckmoov Logistics',
    };
    extractorResult = extraction([
      { field: 'rc_number', value: 'RC-7654321', confidence: 0.94 },
    ]);

    await start(request);
    const finished = await attempt();

    expect(finished.state).toBe('needs_review');
    expect(finished.contradiction).toMatch(
      /^rc_number reads \*+4321 on the document, not \*+4567$/,
    );
  });

  it('ignores a low-confidence reading rather than inventing a contradiction', async () => {
    const request = {
      ...IDENTITY_REQUEST,
      rcNumber: 'RC-1234567',
      checks: ['cac_registration'] as KybVerificationCheck[],
      organizationName: 'Truckmoov Logistics',
    };
    extractorResult = extraction([
      { field: 'rc_number', value: 'RC-7654321', confidence: 0.59 },
    ]);

    await start(request);
    const finished = await attempt();

    expect(finished.contradiction).toBeNull();
    expect(finished.state).toBe('passed');
  });

  it('re-applies the retry schedule and stops after the fifth failed retry', async () => {
    verdicts.identity = 'unavailable';
    await start({ ...IDENTITY_REQUEST, identificationNumber: '12345678901' });

    const delays: Array<number | null> = [];
    let state = '';
    for (let attemptNumber = 0; attemptNumber < 6; attemptNumber += 1) {
      const row = await attempt();
      state = row.state;
      // A finished row also waits before its hand-back is retried; that is not a check retry.
      delays.push(
        row.nextAttemptAt && !isFinalState(row.state)
          ? Math.round((row.nextAttemptAt.getTime() - clock) / MINUTE)
          : null,
      );
      clock += 30 * MINUTE;
    }

    expect(delays).toEqual([1, 2, 4, 8, 15, null]);
    expect(state).toBe('needs_review');
  });

  it('only asks again for checks that are still unanswered', async () => {
    verdicts.identity = 'unavailable';
    const request: KycVerificationRequest = {
      ...IDENTITY_REQUEST,
      identificationNumber: '12345678901',
      rcNumber: 'RC-1234567',
      organizationName: 'Truckmoov Logistics',
      checks: ['cac_registration', 'identity'],
    };

    await start(request);
    const first = await attempt();
    expect(first.state).toBe('waiting_to_retry');

    verdicts.identity = 'match';
    clock += 5 * MINUTE;
    const second = await attempt();

    expect(calls).toEqual(['cac_registration', 'identity', 'identity']);
    expect(second.state).toBe('passed');
    const results = await repository.resultsFor(second.id);
    // The outage row is replaced, not left beside the answer.
    expect(results).toHaveLength(2);
    expect(
      results.find((result) => result.check === 'identity')?.verdict,
    ).toBe('match');
  });

  it('passes an enterprise with no checks without calling anything', async () => {
    await start({ ...IDENTITY_REQUEST, checks: [] });
    const finished = await attempt();

    expect(finished.state).toBe('passed');
    expect(calls).toEqual([]);
    expect(getObject).not.toHaveBeenCalled();
  });

  it('redelivers a final state after the listener failed', async () => {
    const fail = vi.fn().mockRejectedValueOnce(new Error('cluster down'));
    listening({
      subjectType: 'onboarding_application',
      onFinal: async (verification, results) => {
        fail();
        if (fail.mock.calls.length === 1) throw new Error('cluster down');
        delivered.push({ state: verification.state, results });
      },
    });

    await start({ ...IDENTITY_REQUEST, identificationNumber: '12345678901' });
    const first = await attempt();
    expect(first.deliveredAt).toBeNull();

    clock += MINUTE;
    const second = await attempt();

    expect(second.deliveredAt).not.toBeNull();
    expect(delivered).toHaveLength(1);
    expect(delivered[0].state).toBe('passed');
    expect(calls).toEqual(['identity']);
  });

  it('leaves a finished verification undelivered while nobody listens', async () => {
    await start({ ...IDENTITY_REQUEST, identificationNumber: '12345678901' });
    const finished = await attempt();

    expect(finished.state).toBe('passed');
    expect(finished.deliveredAt).toBeNull();
    expect(finished.leaseUntil).toBeNull();

    // The next sweep tries the hand-back again without buying the check again.
    clock += MINUTE;
    const again = await attempt();
    expect(again.deliveryAttempts).toBe(1);
    expect(calls).toEqual(['identity']);
  });

  it('runs two listeners for one subject type', async () => {
    const seen: string[] = [];
    for (const name of ['first', 'second']) {
      listening({
        subjectType: 'onboarding_application',
        onFinal: async () => {
          seen.push(name);
        },
      });
    }

    await engine().start({
      ...IDENTITY_REQUEST,
      identificationNumber: '12345678901',
    });
    await attempt();

    expect(seen).toEqual(['first', 'second']);
  });

  it('answers a replayed start with the same verification', async () => {
    const first = await engine().start(IDENTITY_REQUEST, 'application-1');
    const again = await engine().start(IDENTITY_REQUEST, 'application-1');

    expect(again.id).toBe(first.id);
  });

  it('answers a second start for a live subject with the verification already running', async () => {
    const first = await engine().start(IDENTITY_REQUEST, 'one');
    const second = await engine().start(IDENTITY_REQUEST, 'two');

    expect(second.id).toBe(first.id);
  });

  it('creates one verification when two starts race for the same subject', async () => {
    const request = { ...IDENTITY_REQUEST, identificationNumber: '12345678901' };
    const [first, second] = await Promise.all([
      engine().start(request),
      engine().start(request),
    ]);

    expect(second.id).toBe(first.id);
    expect(await repository.findLiveForSubject('onboarding_application', 'application-1'))
      .toMatchObject({ id: first.id });
  });

  it('sends a check it has no inputs for straight to review instead of retrying', async () => {
    await start({
      subjectType: 'onboarding_application',
      subjectId: 'application-1',
      checks: ['cac_registration'],
      organizationName: 'Truckmoov Logistics',
    });
    const finished = await attempt();

    expect(finished.state).toBe('needs_review');
    expect(calls).toEqual([]);
  });

  it('fails a registry mismatch even when a document also contradicts the form', async () => {
    verdicts.cac_registration = 'mismatch';
    extractorResult = extraction([
      { field: 'rc_number', value: 'RC-7654321', confidence: 0.94 },
    ]);

    await start({
      subjectType: 'onboarding_application',
      subjectId: 'application-1',
      checks: ['cac_registration'],
      organizationName: 'Truckmoov Logistics',
      rcNumber: 'RC-1234567',
      identificationDocument: { ...DOCUMENT, documentType: 'cac_document' },
    });
    const finished = await attempt();

    // A contradiction holds an approval back; it never softens a refusal.
    expect(finished.state).toBe('failed');
  });

  it('runs a kicked verification once when the sweep claims it at the same time', async () => {
    const created = await start({
      ...IDENTITY_REQUEST,
      identificationNumber: '12345678901',
    });

    engine().kick(created.id);
    const [row] = await repository.claimDue(new Date(clock), 1, 120_000);
    if (row) await engine().run(row);
    await settle(() => calls.length > 0);

    expect(calls).toEqual(['identity']);
  });

  it('leaves the row to the sweep when the kick itself fails', async () => {
    const created = await start({
      ...IDENTITY_REQUEST,
      identificationNumber: '12345678901',
    });
    vi.spyOn(repository, 'claim').mockRejectedValueOnce(new Error('db down'));

    engine().kick(created.id);
    await settle(() => false);

    const [row] = await repository.claimDue(new Date(clock), 1, 120_000);
    expect(row?.id).toBe(created.id);
  });

  it('a runner whose lease expired cannot save results or deliver', async () => {
    await start({
      ...IDENTITY_REQUEST,
      identificationNumber: '12345678901',
    });
    let deliveries = 0;
    listening({
      subjectType: 'onboarding_application',
      onFinal: async () => {
        deliveries += 1;
      },
    });

    // Pod A claims the row and stalls inside the provider call.
    const [claimedA] = await repository.claimDue(new Date(clock), 1, 120_000);
    const entered = new Promise<void>((resolve) => {
      called = () => resolve();
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    hold = gate;
    verdicts.identity = 'unavailable';
    const runA = engine().run(claimedA);
    await entered;

    // A's lease expires; pod B claims the same row and answers it while A stalls.
    hold = null;
    clock += 121_000;
    verdicts.identity = 'match';
    const [claimedB] = await repository.claimDue(new Date(clock), 1, 120_000);
    expect(claimedB.attempts).toBe(2);
    verdicts.identity = 'match';
    const finishedB = await engine().run(claimedB);
    expect(finishedB.state).toBe('passed');

    release();
    const stalled = await runA;
    const results = await repository.resultsFor(claimedB.id);

    // A's late write must not land: B's answer and its delivery are the only ones.
    expect(results.map((result) => result.verdict)).toEqual(['match']);
    expect((await repository.findById(claimedB.id))?.state).toBe('passed');
    expect(stalled.deliveredAt).toBeNull();
    expect(deliveries).toBe(1);
  });

  it('masks both numbers when the document reads an identification number differently', async () => {
    extractorResult = extraction(readNumber('12345678909'));

    await start({ ...IDENTITY_REQUEST, identificationNumber: '12345678901' });
    const finished = await attempt();

    expect(finished.state).toBe('needs_review');
    expect(finished.contradiction).toMatch(
      /^identification_number reads \*+8909 on the document, not \*+8901$/,
    );
  });

  it('reads again when an attempt died in checking after an extractor outage', async () => {
    extractorResult = extraction([], 'unavailable');
    vi.spyOn(repository, 'saveResults').mockRejectedValueOnce(new Error('database is away'));

    const created = await start();
    const crashed = await attempt();
    expect(crashed.state).toBe('checking');

    clock += MINUTE;
    const next = await attempt();

    expect(next.id).toBe(created.id);
    expect(extract).toHaveBeenCalledTimes(2);
    expect(next.state).toBe('waiting_to_retry');
  });

  it('gives a failed attempt back with the retry delay instead of holding the lease', async () => {
    vi.spyOn(repository, 'saveResults').mockRejectedValueOnce(new Error('database is away'));
    await start({ ...IDENTITY_REQUEST, identificationNumber: '12345678901' });

    const failed = await attempt();

    expect(failed.leaseUntil).toBeNull();
    expect(failed.nextAttemptAt).toEqual(new Date(NOW.getTime() + MINUTE));
    expect(await repository.claimDue(new Date(clock), 10, 120_000)).toEqual([]);

    clock += MINUTE;
    expect((await attempt()).state).toBe('passed');
  });

  it('sends a row that keeps failing before it concludes to review once its attempts are spent', async () => {
    vi.spyOn(repository, 'saveResults').mockRejectedValue(new Error('value too long'));
    await start({ ...IDENTITY_REQUEST, identificationNumber: '12345678901' });

    let row: KycVerification | undefined;
    // Six attempts fail; the seventh claim finds the budget spent.
    for (let attemptNumber = 0; attemptNumber < 7; attemptNumber += 1) {
      row = await attempt();
      clock += 30 * MINUTE;
    }

    expect(row?.attempts).toBe(7);
    expect(row?.state).toBe('needs_review');
    expect(row?.finalStateSavedAt).not.toBeNull();
  });

  it('cuts a long registry summary to the column instead of failing every attempt', async () => {
    summaryText = `Registry name ${'A'.repeat(400)} does not match the form`;
    await start({ ...IDENTITY_REQUEST, identificationNumber: '12345678901' });

    const finished = await attempt();

    expect(finished.state).toBe('passed');
    const [result] = await repository.resultsFor(finished.id);
    expect(result.summary).toHaveLength(300);
  });

  it('treats an OCR value wider than the column as unreadable', async () => {
    extractorResult = extraction(readNumber('1'.repeat(65)));

    await start();
    const finished = await attempt();

    expect(finished.ocrOutcome).toBe('unreadable');
    expect(finished.identificationNumber).toBeNull();
    expect(finished.state).toBe('needs_review');
    expect(calls).toEqual([]);
  });

  it('records a refused vehicle without stopping the other plates', async () => {
    verdicts.vehicle_registration = 'not_found';
    const request: KycVerificationRequest = {
      subjectType: 'onboarding_application',
      subjectId: 'application-1',
      checks: ['vehicle_registration'],
      vehicles: [
        { registrationNumber: 'ABC-123XY', chassisNumber: null, expectedOwnerName: 'Ada Obi' },
        { registrationNumber: 'DEF-456ZW', chassisNumber: 'CH-1', expectedOwnerName: 'Ada Obi' },
      ],
    };

    await start(request);
    const finished = await attempt();

    expect(calls).toEqual(['vehicle_registration', 'vehicle_registration']);
    expect(finished.state).toBe('failed');
  });
});
