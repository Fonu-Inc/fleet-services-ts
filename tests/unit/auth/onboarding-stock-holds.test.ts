import { describe, expect, it, vi } from 'vitest';
import { reviewOnboardingStock, type OnboardingStockModel, type OriginalStockRequest } from '@auth/device-stock/domain/onboarding-stock-alternatives';
import { dropNoticeDue, gateShortLines, proposeMix, shortfallRefundKobo } from '@auth/device-stock/domain/onboarding-stock-holds';
import { OnboardingStockHoldService } from '@auth/device-stock/application/services/onboarding-stock-hold.service';
import { ConfirmApplicationPaymentUseCase } from '@auth/onboarding/application/use-cases/pay-for-application.use-cases';
import { InMemoryOnboardingApplicationRepository } from '@auth/onboarding/infrastructure/persistence/in-memory-onboarding-application.repository';
import { InMemoryOnboardingPaymentRepository } from '@auth/onboarding/infrastructure/persistence/in-memory-onboarding-payment.repository';
import type { StoredOnboardingApplication } from '@auth/onboarding/domain/onboarding-application.repository';
import type { StoredOnboardingPayment } from '@auth/onboarding/domain/onboarding-payment.repository';

const model = (modelId: string, manufacturer: string, available: number): OnboardingStockModel =>
  ({ modelId, manufacturer, model: modelId, available, features: [], deviceType: 'Tracker', allowedUseCases: [] });
const request = (quantity: number): OriginalStockRequest =>
  ({ ...model('FMB920', 'Teltonika', 0), requestId: 'req-1', held: 0, quantity, useCase: 'Vehicle tracking', supported: true });

const lines = [
  { requestId: 'req-1', modelId: 'FMB920', manufacturer: 'Teltonika', model: 'FMB920', quantity: 3, replacement: false },
];

function application(): StoredOnboardingApplication {
  const now = new Date();
  return {
    id: 'app-1', reference: 'APP-2026-STCK', tokenHash: 'hash', applicantType: 'fleet_provider',
    organizationName: 'Arne logistics Ltd', businessEmail: 'jane@arne.com', billingEmail: 'accounts@arne.com',
    billingEmailVerifiedAt: now, status: 'approved', stage: 'payment', tenantId: 'tenant-1', m2mPlanCode: 'm2m_standard',
    createdAt: now, updatedAt: now,
  } as unknown as StoredOnboardingApplication;
}

function payment(): StoredOnboardingPayment {
  const now = new Date();
  return {
    id: 'pay-1', applicationId: 'app-1', tenantId: 'tenant-1', reference: 'FPA-APP-2026-STCK-1', provider: 'test',
    amountKobo: 300_000, authorizationUrl: null, billingEmail: 'accounts@arne.com', planCode: 'm2m_standard', deviceCount: 3,
    orderSummary: { deviceCount: 3, deviceLines: lines } as never, quotationId: null, invoiceId: null, method: null,
    customerName: 'Arne logistics Ltd', note: null, autoReconciled: true, status: 'pending', paidAt: null, createdAt: now, updatedAt: now,
  } as unknown as StoredOnboardingPayment;
}

function holdService(repo: Record<string, unknown>, send = vi.fn(async () => {}), wallet?: Record<string, unknown>) {
  const applications = { findById: vi.fn(async () => application()), replaceTokenHash: vi.fn(async () => {}) };
  const service = new OnboardingStockHoldService(
    { enabled: true, markShortfallNotified: vi.fn(), markDropNotified: vi.fn(), freeStock: vi.fn(async () => []), dropCandidates: vi.fn(async () => []), ...repo } as never,
    { app: { tenantAppUrl: 'https://app.example.test' } } as never,
    { send } as never,
    applications as never,
    {} as never,
    wallet as never,
  );
  return { service, send, applications };
}

describe('payment gate re-check', () => {
  it('passes when the same model and quantity are still free, ignoring other soft holds', () => {
    const review = reviewOnboardingStock([request(3)], [model('FMB920', 'Teltonika', 3)], []);
    expect(gateShortLines(review.lines)).toEqual([]);
    expect(proposeMix(review.lines)).toEqual([]);
  });

  it('stops when stock fell and proposes a compatible mix covering the gap', () => {
    const review = reviewOnboardingStock([request(5)], [
      model('FMB920', 'Teltonika', 2), model('FMC130', 'Teltonika', 2), model('FMC920', 'Teltonika', 1), model('GV300', 'Queclink', 9),
    ], []);
    expect(gateShortLines(review.lines).map((l) => l.waiting)).toEqual([3]);
    expect(proposeMix(review.lines)).toEqual([
      { requestId: 'req-1', modelId: 'FMC130', quantity: 2 },
      { requestId: 'req-1', modelId: 'FMC920', quantity: 1 },
    ]);
    const accepted = reviewOnboardingStock([request(5)], [
      model('FMB920', 'Teltonika', 2), model('FMC130', 'Teltonika', 2), model('FMC920', 'Teltonika', 1),
    ], proposeMix(review.lines));
    expect(gateShortLines(accepted.lines)).toEqual([]);
    expect(accepted.deviceCount).toBe(5);
  });

  it('proposes nothing when no compatible model is in stock', () => {
    const review = reviewOnboardingStock([request(4)], [model('FMB920', 'Teltonika', 1)], []);
    expect(gateShortLines(review.lines)).toHaveLength(1);
    expect(proposeMix(review.lines)).toEqual([]);
  });
});

describe('lost race after payment', () => {
  it('keeps the payment, holds the stage and tells the payer which devices ran out', async () => {
    const shortfall = { id: 's-1', applicationId: 'app-1', paymentReference: 'FPA-APP-2026-STCK-1', requestId: 'req-1', modelId: 'FMB920',
      manufacturer: 'Teltonika', model: 'FMB920', paid: 3, short: 2, status: 'open', refundKobo: null, notifiedAt: null, createdAt: new Date() };
    const markShortfallNotified = vi.fn();
    const { service, send } = holdService({
      allocatePaid: vi.fn(async () => ({ fresh: true, allocated: 1, shortfalls: [shortfall], modelIds: ['FMB920'] })),
      markShortfallNotified,
    });
    await service.allocate(payment(), lines);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Action needed: some of your devices ran out', to: 'accounts@arne.com' }));
    expect(markShortfallNotified).toHaveBeenCalledWith(['s-1']);
  });

  it('does not notify twice when the same confirmation is replayed', async () => {
    const { service, send } = holdService({ allocatePaid: vi.fn(async () => ({ fresh: false, allocated: 1, shortfalls: [{ id: 's-1' }], modelIds: [] })) });
    await service.allocate(payment(), lines);
    expect(send).not.toHaveBeenCalled();
  });

  it('settles the payment but advances only once the shortfall is chosen', async () => {
    const applications = new InMemoryOnboardingApplicationRepository();
    const payments = new InMemoryOnboardingPaymentRepository();
    await applications.save(application());
    await payments.save(payment());
    let open = true;
    const holds = {
      enabled: true,
      paidLines: () => lines,
      allocate: vi.fn(async () => ({ fresh: true, allocated: 1, shortfalls: [{ short: 2 }], modelIds: ['FMB920'] })),
      readyToAdvance: vi.fn(async () => !open),
    };
    const billing = { paymentReceived: vi.fn(async () => {}), repair: vi.fn(async () => {}) };
    const confirm = new ConfirmApplicationPaymentUseCase(applications, payments, billing as never, { raise: vi.fn() } as never, undefined, holds as never);

    await confirm.execute('FPA-APP-2026-STCK-1', true, { amountKobo: 300_000, currency: 'NGN' });
    expect((await payments.findByReference('FPA-APP-2026-STCK-1'))?.status).toBe('paid');
    expect(billing.paymentReceived).toHaveBeenCalledTimes(1);
    expect((await applications.findById('app-1'))?.stage).toBe('payment');

    open = false;
    await confirm.execute('FPA-APP-2026-STCK-1', true);
    expect((await applications.findById('app-1'))?.stage).toBe('installation_scheduling');
    expect(holds.allocate).toHaveBeenCalledTimes(2);
  });

  it('keeps a fully refunded payer at payment so they can pick devices and pay again', async () => {
    const applications = new InMemoryOnboardingApplicationRepository();
    const payments = new InMemoryOnboardingPaymentRepository();
    await applications.save(application());
    await payments.save(payment());
    const holds = {
      enabled: true,
      paidLines: () => lines,
      allocate: vi.fn(async () => ({ fresh: true, allocated: 0, shortfalls: [{ short: 3 }], modelIds: [] })),
      readyToAdvance: vi.fn(async () => false),
    };
    const billing = { paymentReceived: vi.fn(async () => {}), repair: vi.fn(async () => {}) };
    const confirm = new ConfirmApplicationPaymentUseCase(applications, payments, billing as never, { raise: vi.fn() } as never, undefined, holds as never);

    await confirm.execute('FPA-APP-2026-STCK-1', true, { amountKobo: 300_000, currency: 'NGN' });
    expect(holds.readyToAdvance).toHaveBeenCalledWith('app-1', 'FPA-APP-2026-STCK-1');
    expect((await applications.findById('app-1'))?.stage).toBe('payment');

    await payments.save({ ...(await payments.findByReference('FPA-APP-2026-STCK-1'))!, status: 'refunded' });
    await confirm.execute('FPA-APP-2026-STCK-1', true);
    expect((await applications.findById('app-1'))?.stage).toBe('payment');
    expect(await payments.findPaidForApplication('app-1')).toBeNull();
  });

  it('credits a full refund to the wallet and voids the payment that bought nothing', async () => {
    const row = { id: 's-9', applicationId: 'app-1', paymentReference: 'FPA-APP-2026-STCK-1', requestId: 'req-1', modelId: 'FMB920',
      manufacturer: 'Teltonika', model: 'FMB920', paid: 3, short: 3, status: 'refund_pending', refundKobo: 300_000, notifiedAt: null, createdAt: new Date() };
    const setShortfall = vi.fn(async () => {});
    const voidFullyRefundedPayment = vi.fn(async () => true);
    const credit = vi.fn(async () => ({ ok: true, replayed: false }));
    const { service } = holdService({
      waitingShortfalls: vi.fn(async () => [row]),
      applicationShortfalls: vi.fn(async () => [row]),
      transaction: vi.fn(async (_key: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
      setShortfall,
      voidFullyRefundedPayment,
    }, vi.fn(async () => {}), { ensure: vi.fn(async () => ({})), credit });

    await service.fillWaitlisted();
    expect(credit).toHaveBeenCalledWith('tenant-1', 300_000, expect.objectContaining({ category: 'refund', idempotencyKey: 'onboarding-shortfall:s-9' }));
    expect(setShortfall).toHaveBeenCalledWith({}, 's-9', 3, 'refunded');
    expect(voidFullyRefundedPayment).toHaveBeenCalledWith('FPA-APP-2026-STCK-1');
  });

  it('refunds only the unallocated share, never more than was paid', () => {
    expect(shortfallRefundKobo(300_000, 3, 2)).toBe(200_000);
    expect(shortfallRefundKobo(100_000, 3, 1)).toBe(33_333);
    expect(shortfallRefundKobo(100_000, 3, 9)).toBe(100_000);
    expect(shortfallRefundKobo(100_000, 0, 1)).toBe(0);
    expect(shortfallRefundKobo(400_000, 3, 1, 100_000)).toBe(100_000);
    expect(shortfallRefundKobo(400_000, 3, 3, 100_000)).toBe(400_000);
  });
});

describe('stock drop notice', () => {
  it('is due only when free stock falls below the soft hold, once per drop', () => {
    expect(dropNoticeDue(5, 2, false)).toBe(true);
    expect(dropNoticeDue(5, 2, true)).toBe(false);
    expect(dropNoticeDue(5, 5, false)).toBe(false);
    expect(dropNoticeDue(0, 0, false)).toBe(false);
  });

  it('emails only unpaid applicants whose pick now exceeds what is left', async () => {
    const markDropNotified = vi.fn();
    const { service, send } = holdService({
      allocatePaid: vi.fn(async () => ({ fresh: true, allocated: 3, shortfalls: [], modelIds: ['FMB920'] })),
      freeStock: vi.fn(async () => [model('FMB920', 'Teltonika', 2)]),
      dropCandidates: vi.fn(async () => [
        { applicationId: 'app-2', modelId: 'FMB920', manufacturer: 'Teltonika', model: 'FMB920', need: 5, notified: false, requestIds: ['r-2'] },
        { applicationId: 'app-3', modelId: 'FMB920', manufacturer: 'Teltonika', model: 'FMB920', need: 2, notified: false, requestIds: ['r-3'] },
        { applicationId: 'app-4', modelId: 'FMB920', manufacturer: 'Teltonika', model: 'FMB920', need: 4, notified: true, requestIds: ['r-4'] },
      ]),
      markDropNotified,
    });
    await service.allocate(payment(), lines);
    expect(send).toHaveBeenCalledTimes(1);
    expect(String((send.mock.calls[0] as unknown as [{ template: string }])[0].template))
      .toContain('Someone else has paid for some of these devices; only 2 are left of the 5 Teltonika FMB920 you picked.');
    expect(markDropNotified).toHaveBeenCalledWith(['r-2']);
  });
});
