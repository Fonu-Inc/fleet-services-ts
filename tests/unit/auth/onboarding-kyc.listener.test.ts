import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KycResultListeners,
  type KycStoredCheckResult,
  type KycVerification,
} from '@auth/kyc';
import { InMemoryOnboardingApplicationRepository } from '@auth/onboarding/infrastructure/persistence/in-memory-onboarding-application.repository';
import { InMemoryVerificationResultRepository } from '@auth/onboarding/infrastructure/persistence/in-memory-verification-result.repository';
import type { StoredOnboardingApplication } from '@auth/onboarding/domain/onboarding-application.repository';
import { OnboardingKycListener } from '@auth/onboarding/application/listeners/onboarding-kyc.listener';

const NOW = new Date('2026-12-08T10:00:00Z');

function application(
  overrides: Partial<StoredOnboardingApplication> = {},
): StoredOnboardingApplication {
  return {
    id: 'app-1',
    reference: 'APP-2026-AAAA',
    tokenHash: 'hash',
    applicantType: 'owner_operator',
    organizationName: 'Arne logistics Ltd',
    businessEmail: 'jane@arne.com',
    organizationPhone: '+2348000000000',
    contactFullName: 'Jane Doe',
    contactRole: null,
    streetAddress: 'Mazi Fedelis Street',
    city: 'Abuja',
    state: 'FCT',
    rcNumber: null,
    taxIdentificationNumber: null,
    identificationType: 'nin',
    identificationNumber: '12345678901',
    m2mPlanCode: 'm2m_standard',
    billingCycle: 'annual',
    billingEmail: null,
    billingEmailVerifiedAt: null,
    emailVerifiedAt: NOW,
    phoneVerifiedAt: NOW,
    status: 'submitted',
    stage: 'application',
    submittedAt: NOW,
    reviewedBy: null,
    reviewedAt: null,
    decisionReason: null,
    tenantId: null,
    setupLinkStatus: null,
    setupLinkSentAt: null,
    setupLinkError: null,
    setupLinkAttempts: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function verification(
  state: KycVerification['state'],
  overrides: Partial<KycVerification> = {},
): KycVerification {
  return {
    id: 'ver-1',
    subjectType: 'onboarding_application',
    subjectId: 'app-1',
    idempotencyKey: 'idem-1',
    checks: ['identity', 'vehicle_registration'],
    organizationName: 'Arne logistics Ltd',
    contactFullName: 'Jane Doe',
    rcNumber: null,
    taxIdentificationNumber: null,
    identificationType: 'nin',
    identificationNumber: { value: '12345678901', source: 'form' },
    vehicles: [],
    identificationDocument: null,
    ocrOutcome: 'not_needed',
    contradiction: null,
    state,
    attempts: 1,
    nextAttemptAt: null,
    leaseUntil: null,
    finalStateSavedAt: NOW,
    deliveredAt: null,
    deliveryAttempts: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function result(
  overrides: Partial<KycStoredCheckResult> = {},
): KycStoredCheckResult {
  return {
    id: 'res-1',
    verificationId: 'ver-1',
    check: 'identity',
    verdict: 'match',
    provider: 'dojah',
    reference: '12345678901',
    summary: 'Name and number match.',
    failureReason: null,
    checkedAt: NOW,
    ...overrides,
  };
}

describe('OnboardingKycListener', () => {
  let applications: InMemoryOnboardingApplicationRepository;
  let approve: { executeAsSystem: ReturnType<typeof vi.fn> };
  let reject: { executeAsSystem: ReturnType<typeof vi.fn> };
  let results: InMemoryVerificationResultRepository;
  let activityLog: { record: ReturnType<typeof vi.fn> };
  let listener: OnboardingKycListener;

  beforeEach(async () => {
    applications = new InMemoryOnboardingApplicationRepository();
    await applications.save(application());
    approve = { executeAsSystem: vi.fn(async () => undefined) };
    reject = { executeAsSystem: vi.fn(async () => undefined) };
    results = new InMemoryVerificationResultRepository();
    activityLog = { record: vi.fn(async () => undefined) };
    listener = new OnboardingKycListener(
      applications,
      approve as never,
      reject as never,
      results,
      activityLog as never,
      new KycResultListeners(),
    );
  });

  it('approves the application a passed verification belongs to', async () => {
    await listener.onFinal(verification('passed'), [result()]);

    expect(approve.executeAsSystem).toHaveBeenCalledWith('app-1');
    expect(reject.executeAsSystem).not.toHaveBeenCalled();
    expect((await applications.findById('app-1'))?.status).toBe('submitted');
  });

  it('rejects with the check that said no', async () => {
    await listener.onFinal(verification('failed'), [
      result({ verdict: 'mismatch', summary: 'Name does not match.' }),
    ]);

    expect(reject.executeAsSystem).toHaveBeenCalledWith(
      'app-1',
      'identity: Name does not match.',
    );
    expect(approve.executeAsSystem).not.toHaveBeenCalled();
  });

  it('sends a review-case to the queue and says why', async () => {
    await listener.onFinal(verification('needs_review'), [
      result(),
      result({
        id: 'res-2',
        check: 'vehicle_registration',
        verdict: 'not_found',
        reference: 'ABC-123-XY',
        summary: 'No such vehicle.',
      }),
    ]);

    const stored = await applications.findById('app-1');
    expect(stored?.status).toBe('under_review');
    // A not-found the engine would not reject on is carried into the queue, not dropped.
    expect(stored?.decisionReason).toBe(
      'The checks need a person to confirm them: vehicle registration (ABC-123-XY): No such vehicle.',
    );
    expect(approve.executeAsSystem).not.toHaveBeenCalled();
    expect(reject.executeAsSystem).not.toHaveBeenCalled();
  });

  it('says why when a contradiction held the approval back', async () => {
    await listener.onFinal(
      verification('needs_review', {
        contradiction: 'The RC number on the document reads RC7654321.',
      }),
      [result(), result({ id: 'res-2', check: 'vehicle_registration' })],
    );

    expect((await applications.findById('app-1'))?.decisionReason).toContain(
      'documents disagree',
    );
  });

  it('leaves an application a person already decided alone', async () => {
    await applications.save(application({ status: 'approved' }));

    await listener.onFinal(verification('failed'), [
      result({ verdict: 'mismatch' }),
    ]);

    expect(approve.executeAsSystem).not.toHaveBeenCalled();
    expect(reject.executeAsSystem).not.toHaveBeenCalled();
    expect((await applications.findById('app-1'))?.status).toBe('approved');
  });

  it('keeps the per-check evidence the reviewer screen reads', async () => {
    await listener.onFinal(verification('needs_review'), [
      result(),
      result({
        id: 'res-2',
        check: 'vehicle_registration',
        verdict: 'not_found',
        reference: 'ABC-123-XY',
      }),
    ]);

    const stored = await results.findByApplicationId('app-1');
    expect(stored.map((entry) => [entry.check, entry.verdict])).toEqual([
      ['identity', 'match'],
      ['vehicle_registration', 'not_found'],
    ]);
    expect(stored[0].applicationId).toBe('app-1');
  });

  it('records the decision on the timeline, as the submit response used to', async () => {
    await listener.onFinal(verification('passed'), [result()]);

    expect(activityLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'onboarding.application.automated_decision',
        summary: 'Automated decision: approve',
        entityId: 'app-1',
      }),
    );
  });

  it('does not rewrite the evidence of an application a person already decided', async () => {
    await applications.save(application({ status: 'approved' }));

    await listener.onFinal(verification('passed'), [result()]);

    expect(await results.findByApplicationId('app-1')).toHaveLength(0);
  });

  it('ignores a verification whose application is gone', async () => {
    await expect(
      listener.onFinal(verification('passed', { subjectId: 'missing' }), []),
    ).resolves.toBeUndefined();
    expect(approve.executeAsSystem).not.toHaveBeenCalled();
  });

  it('holds a failed approval for a person instead of leaving it stuck', async () => {
    approve.executeAsSystem.mockRejectedValueOnce(new Error('email in use'));

    await listener.onFinal(verification('passed'), [result()]);

    const stored = await applications.findById('app-1');
    expect(stored?.status).toBe('under_review');
    expect(stored?.decisionReason).toBe('Automated checks could not be completed.');
  });

  it('registers itself so the engine can deliver to it', () => {
    expect(listener.subjectType).toBe('onboarding_application');
  });
});
