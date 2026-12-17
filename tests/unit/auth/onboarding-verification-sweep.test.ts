import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '@shared/config';
import type { KycVerificationRequest } from '@auth/kyc';
import { InMemoryKycVerificationRepository } from '@auth/kyc/infrastructure/persistence/in-memory-kyc-verification.repository';
import type { KycVerifications } from '@auth/kyc/application/kyc-verifications';
import { InMemoryOnboardingApplicationRepository } from '@auth/onboarding/infrastructure/persistence/in-memory-onboarding-application.repository';
import type { StoredOnboardingApplication } from '@auth/onboarding/domain/onboarding-application.repository';
import { OnboardingVerificationSweepService } from '@auth/onboarding/infrastructure/sweeps/onboarding-verification-sweep.service';

const NOW = new Date('2026-12-08T10:00:00Z');
const MINUTE = 60_000;

function application(
  overrides: Partial<StoredOnboardingApplication> = {},
): StoredOnboardingApplication {
  return {
    id: 'app-1',
    reference: 'APP-2026-AAAA',
    tokenHash: 'hash',
    billingCycle: 'annual',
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
    billingEmail: null,
    billingEmailVerifiedAt: null,
    emailVerifiedAt: NOW,
    phoneVerifiedAt: NOW,
    status: 'submitted',
    stage: 'application',
    submittedAt: new Date(NOW.getTime() - 10 * MINUTE),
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

describe('onboarding verification sweep', () => {
  let applications: InMemoryOnboardingApplicationRepository;
  let verifications: InMemoryKycVerificationRepository;
  let starts: KycVerificationRequest[];
  let start: ReturnType<typeof vi.fn>;
  let kick: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    applications = new InMemoryOnboardingApplicationRepository();
    verifications = new InMemoryKycVerificationRepository();
    starts = [];
    start = vi.fn(async (request: KycVerificationRequest) => {
      starts.push(request);
      return verifications.create(
        { ...request, id: `verification-${starts.length}`, idempotencyKey: `key-${starts.length}` },
        NOW,
      );
    });
    kick = vi.fn();
  });

  function sweep(mode?: 'checks' | 'pass' | 'unavailable'): OnboardingVerificationSweepService {
    const engine = {
      latestForSubject: (type: 'onboarding_application', id: string) =>
        verifications.findLatestForSubject(type, id),
      start,
      kick,
    } as unknown as KycVerifications;

    return new OnboardingVerificationSweepService(
      { persistence: { backend: 'in-memory' } } as unknown as AppConfigService,
      applications,
      engine,
      undefined,
      undefined,
      mode ? ({ mode: async () => mode } as never) : undefined,
    );
  }

  it('starts nothing while KYC for the type is switched off and unavailable', async () => {
    await applications.save(application());

    expect(await sweep('unavailable').run(NOW)).toEqual({ started: 0 });
    expect(start).not.toHaveBeenCalled();
  });

  it('still starts a stuck application while KYC passes everyone, for the engine to approve', async () => {
    await applications.save(application());

    expect(await sweep('pass').run(NOW)).toEqual({ started: 1 });
    expect(kick).toHaveBeenCalledWith('verification-1');
  });

  it('starts the verification a failed submit left behind', async () => {
    await applications.save(application());

    expect(await sweep().run(NOW)).toEqual({ started: 1 });

    expect(starts.map((request) => request.subjectId)).toEqual(['app-1']);
    expect(kick).toHaveBeenCalledWith('verification-1');
    expect(
      await verifications.findLatestForSubject('onboarding_application', 'app-1'),
    ).not.toBeNull();
  });

  it('leaves an application that already has a verification alone', async () => {
    await applications.save(application());
    await verifications.create(
      {
        subjectType: 'onboarding_application',
        subjectId: 'app-1',
        checks: ['identity'],
        id: 'verification-1',
        idempotencyKey: 'key-1',
      },
      NOW,
    );

    expect(await sweep().run(NOW)).toEqual({ started: 0 });
    expect(start).not.toHaveBeenCalled();
  });

  async function finishedVerification(at: Date, id: string): Promise<void> {
    await verifications.create(
      {
        subjectType: 'onboarding_application',
        subjectId: 'app-1',
        checks: ['identity'],
        id,
        idempotencyKey: `key-${id}`,
      },
      at,
    );
    const [claimed] = await verifications.claimDue(at, 1, 30_000);
    await verifications.saveFinal(claimed.id, 'failed', at, claimed.leaseUntil!);
  }

  it('starts a resubmission whose only verification is from before it', async () => {
    await applications.save(application());
    // Finished before the application was resubmitted ten minutes ago.
    await finishedVerification(new Date(NOW.getTime() - 20 * MINUTE), 'verification-old');

    expect(await sweep().run(NOW)).toEqual({ started: 1 });
    expect(starts.map((request) => request.subjectId)).toEqual(['app-1']);
  });

  it('leaves an application alone once the verification for this submission finished', async () => {
    await applications.save(application());
    await finishedVerification(new Date(NOW.getTime() - 5 * MINUTE), 'verification-new');

    expect(await sweep().run(NOW)).toEqual({ started: 0 });
    expect(start).not.toHaveBeenCalled();
  });

  it('waits out the grace period so a submit in flight is not started twice', async () => {
    await applications.save(
      application({ submittedAt: new Date(NOW.getTime() - 1_000) }),
    );

    expect(await sweep().run(NOW)).toEqual({ started: 0 });
  });

  it('ignores an application a person already moved on', async () => {
    await applications.save(application({ status: 'under_review' }));

    expect(await sweep().run(NOW)).toEqual({ started: 0 });
    expect(start).not.toHaveBeenCalled();
  });

  it('keeps the batch going after one failed start and retries it next tick', async () => {
    for (const id of ['app-1', 'app-2']) {
      await applications.save(application({ id, reference: `APP-${id}` }));
    }
    start.mockRejectedValueOnce(new Error('database is away'));

    // Ordered by submission time, so the first of the two fails.
    expect(await sweep().run(NOW)).toEqual({ started: 1 });
    expect(kick).toHaveBeenCalledTimes(1);

    expect(await sweep().run(new Date(NOW.getTime() + MINUTE))).toEqual({
      started: 1,
    });
    // Three attempts: the failed one, the second application, and its retry.
    expect(start).toHaveBeenCalledTimes(3);
  });
});
