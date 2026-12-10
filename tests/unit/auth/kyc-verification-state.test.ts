import { describe, expect, it } from 'vitest';
import {
  KYC_RETRY_DELAYS_MINUTES,
  KYC_VERIFICATION_STATES,
  KycTransitionError,
  assessVerification,
  assertTransition,
  canTransition,
  isFinalState,
  retryDelayMinutes,
  type KycIdentifier,
  type KycStoredCheckResult,
  type KycVerification,
  type KycVerificationState,
  type OcrOutcome,
} from '@auth/kyc/domain/verification';

const ALLOWED: Record<KycVerificationState, KycVerificationState[]> = {
  queued: ['reading_documents', 'checking', 'needs_review'],
  reading_documents: ['checking', 'waiting_to_retry', 'needs_review'],
  checking: ['reading_documents', 'waiting_to_retry', 'passed', 'failed', 'needs_review'],
  waiting_to_retry: ['reading_documents', 'checking', 'needs_review'],
  passed: [],
  failed: [],
  needs_review: [],
};

function verification(overrides: Partial<KycVerification> = {}): KycVerification {
  return {
    id: 'verification-1',
    subjectType: 'onboarding_application',
    subjectId: 'application-1',
    idempotencyKey: 'key-1',
    checks: ['identity', 'vehicle_registration'],
    organizationName: 'Arne Logistics Ltd',
    contactFullName: 'Ada Obi',
    rcNumber: null,
    taxIdentificationNumber: null,
    identificationType: 'nin',
    identificationNumber: { value: '12345678901', source: 'form' },
    vehicles: [
      {
        registrationNumber: 'LSD-123-AA',
        chassisNumber: null,
        expectedOwnerName: 'Ada Obi',
      },
    ],
    identificationDocument: null,
    ocrOutcome: 'not_needed',
    contradiction: null,
    state: 'checking',
    attempts: 1,
    nextAttemptAt: null,
    leaseUntil: null,
    finalStateSavedAt: null,
    deliveredAt: null,
    deliveryAttempts: 0,
    createdAt: new Date('2026-12-08T00:00:00Z'),
    updatedAt: new Date('2026-12-08T00:00:00Z'),
    ...overrides,
  };
}

function result(
  overrides: Partial<KycStoredCheckResult> = {},
): KycStoredCheckResult {
  return {
    id: 'result-1',
    verificationId: 'verification-1',
    check: 'identity',
    verdict: 'match',
    provider: 'qoreid',
    reference: '12345678901',
    summary: 'The registry confirmed the detail.',
    failureReason: null,
    checkedAt: new Date('2026-12-08T00:00:00Z'),
    ...overrides,
  };
}

const MATCHED: KycStoredCheckResult[] = [
  result(),
  result({ id: 'result-2', check: 'vehicle_registration', reference: 'LSD-123-AA' }),
];

describe('verification transitions', () => {
  const pairs = KYC_VERIFICATION_STATES.flatMap((from) =>
    KYC_VERIFICATION_STATES.map((to) => ({ from, to })),
  );

  it.each(pairs)('$from -> $to', ({ from, to }) => {
    const allowed = ALLOWED[from].includes(to);
    expect(canTransition(from, to)).toBe(allowed);
    if (allowed) {
      expect(() => assertTransition(from, to)).not.toThrow();
    } else {
      expect(() => assertTransition(from, to)).toThrow(KycTransitionError);
    }
  });

  it('treats exactly the three decided states as final', () => {
    expect(KYC_VERIFICATION_STATES.filter(isFinalState)).toEqual([
      'passed',
      'failed',
      'needs_review',
    ]);
  });
});

describe('retry schedule', () => {
  it('waits 1, 2, 4, 8 and 15 minutes and then stops', () => {
    expect([1, 2, 3, 4, 5].map(retryDelayMinutes)).toEqual([
      ...KYC_RETRY_DELAYS_MINUTES,
    ]);
    // The sixth try is the fifth retry's failure: no delay follows it.
    expect(retryDelayMinutes(6)).toBeNull();
  });
});

describe('final state from the answers', () => {
  const cases: {
    name: string;
    verification?: Partial<KycVerification>;
    results: KycStoredCheckResult[];
    expected: 'passed' | 'failed' | 'needs_review' | 'retry';
  }[] = [
    { name: 'every required check matched', results: MATCHED, expected: 'passed' },
    {
      name: 'a required check mismatched',
      results: [MATCHED[0], result({ id: 'r2', check: 'vehicle_registration', reference: 'LSD-123-AA', verdict: 'mismatch' })],
      expected: 'failed',
    },
    {
      name: 'a typed number was not found',
      results: [MATCHED[0], result({ id: 'r2', check: 'vehicle_registration', reference: 'LSD-123-AA', verdict: 'not_found' })],
      expected: 'failed',
    },
    {
      name: 'an OCR-read number was not found',
      verification: {
        identificationNumber: { value: '12345678901', source: 'ocr' } as KycIdentifier,
        ocrOutcome: 'read' as OcrOutcome,
      },
      results: [result({ verdict: 'not_found' }), MATCHED[1]],
      expected: 'needs_review',
    },
    {
      name: 'a provider stayed unavailable',
      results: [result({ verdict: 'unavailable', provider: 'none' }), MATCHED[1]],
      expected: 'retry',
    },
    {
      name: 'a vehicle check has no answer yet',
      results: [MATCHED[0]],
      expected: 'retry',
    },
    {
      name: 'a mismatch wins over an unanswered check',
      results: [result({ verdict: 'mismatch' }), result({ id: 'r3', check: 'vehicle_registration', reference: 'LSD-123-AA', verdict: 'unavailable' })],
      expected: 'failed',
    },
    {
      name: 'no identification type',
      verification: { identificationType: null },
      results: MATCHED,
      expected: 'needs_review',
    },
    {
      name: 'no identifier and the document was unreadable',
      verification: { identificationNumber: null, ocrOutcome: 'unreadable' },
      results: [MATCHED[1]],
      expected: 'needs_review',
    },
    {
      name: 'no identifier, no document',
      verification: { identificationNumber: null, ocrOutcome: 'not_needed' },
      results: [MATCHED[1]],
      expected: 'needs_review',
    },
    {
      name: 'no identifier because the extractor was down',
      verification: { identificationNumber: null, ocrOutcome: 'unavailable' },
      results: [MATCHED[1]],
      expected: 'retry',
    },
    {
      name: 'a document contradicts the form',
      verification: { contradiction: 'rc_number reads RC9 on the document, not RC1' },
      results: MATCHED,
      expected: 'needs_review',
    },
    {
      name: 'only the checks that were asked for count',
      verification: { checks: ['vehicle_registration'] },
      results: [MATCHED[1]],
      expected: 'passed',
    },
  ];

  it.each(cases)('$name', ({ verification: overrides, results, expected }) => {
    const assessment = assessVerification(verification(overrides), results);
    expect(assessment.kind === 'retry' ? 'retry' : assessment.state).toBe(expected);
  });
});
