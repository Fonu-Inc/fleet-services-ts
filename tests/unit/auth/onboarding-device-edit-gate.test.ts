import { describe, expect, it, vi } from 'vitest';
import { InMemoryOnboardingApplicationRepository } from '@auth/onboarding/infrastructure/persistence/in-memory-onboarding-application.repository';
import { InMemoryOnboardingPaymentRepository } from '@auth/onboarding/infrastructure/persistence/in-memory-onboarding-payment.repository';
import {
  RemoveApplicationDeviceRequestUseCase,
  RequestApplicationDevicesUseCase,
} from '@auth/onboarding/application/use-cases/manage-application-device-requests.use-cases';
import { ApplicationNotEditableError, canEditDeviceRequests } from '@auth/onboarding/domain/onboarding-application.support';
import type { StoredOnboardingApplication } from '@auth/onboarding/domain/onboarding-application.repository';
import type { StoredOnboardingPayment } from '@auth/onboarding/domain/onboarding-payment.repository';

const approved = { status: 'approved', stage: 'payment' } as StoredOnboardingApplication;

function application(overrides: Partial<StoredOnboardingApplication>): StoredOnboardingApplication {
  return {
    id: 'a1', reference: 'APP-1', applicantType: 'fleet_provider', status: 'approved', stage: 'payment', tenantId: 't1',
    organizationName: 'Arne Logistics', submittedAt: new Date(), createdAt: new Date(), updatedAt: new Date(), ...overrides,
  } as StoredOnboardingApplication;
}

function payment(status: StoredOnboardingPayment['status']): StoredOnboardingPayment {
  const now = new Date();
  return {
    id: 'p1', applicationId: 'a1', tenantId: 't1', reference: 'FPA-APP-1-1', provider: 'test', amountKobo: 100_000, authorizationUrl: 'https://pay',
    billingEmail: 'b@arne.com', planCode: 'm2m', deviceCount: 1, orderSummary: null, quotationId: null, invoiceId: null, method: null,
    customerName: 'Arne', note: null, autoReconciled: true, status, paidAt: status === 'paid' ? now : null, createdAt: now, updatedAt: now,
  } as unknown as StoredOnboardingPayment;
}

async function build(app: StoredOnboardingApplication, latest: StoredOnboardingPayment | null) {
  const applications = new InMemoryOnboardingApplicationRepository();
  const payments = new InMemoryOnboardingPaymentRepository();
  await applications.save(app);
  await applications.saveVehicle({ id: 'v1', applicationId: 'a1', registrationNumber: 'LAG-001-AA', chassisNumber: null, createdAt: new Date(), updatedAt: new Date() } as never);
  await applications.saveVehicle({ id: 'v2', applicationId: 'a1', registrationNumber: 'LAG-002-AA', chassisNumber: null, createdAt: new Date(), updatedAt: new Date() } as never);
  if (latest) await payments.save(latest);
  const holds = { recordPick: vi.fn(async () => {}), assertRequestEditable: vi.fn(async () => {}), requestChanged: vi.fn(async () => {}) };
  const getApplication = { resolve: vi.fn(async () => app) };
  const add = Reflect.construct(RequestApplicationDevicesUseCase, [
    applications, getApplication, { availability: vi.fn(async () => ({ tracked: true, availableQuantity: 10 })) },
    { generate: () => 'r-new' }, undefined, holds, payments,
  ]) as RequestApplicationDevicesUseCase;
  const remove = Reflect.construct(RemoveApplicationDeviceRequestUseCase, [applications, getApplication, payments, holds]) as RemoveApplicationDeviceRequestUseCase;
  return { add, remove, applications, payments, holds };
}

const pick = { applicationId: 'a1', applicationToken: 't', quantity: 2, useCase: 'Tracking the Lagos fleet' };

describe('device edits after approval', () => {
  it('allows devices only while approved and unpaid; a refunded order counts as unpaid', () => {
    expect(canEditDeviceRequests(approved, null)).toBe(true);
    expect(canEditDeviceRequests(approved, { status: 'pending' })).toBe(true);
    expect(canEditDeviceRequests(approved, { status: 'refunded' })).toBe(true);
    expect(canEditDeviceRequests(approved, { status: 'paid' })).toBe(false);
    expect(canEditDeviceRequests({ status: 'approved', stage: 'installation_scheduling' } as StoredOnboardingApplication, null)).toBe(false);
    expect(canEditDeviceRequests({ status: 'submitted', stage: 'application' } as StoredOnboardingApplication, null)).toBe(false);
    expect(canEditDeviceRequests({ status: 'draft', stage: 'application' } as StoredOnboardingApplication, { status: 'paid' })).toBe(true);
  });

  it('saves a new pick for an approved, unpaid application and re-runs the hold and gate row', async () => {
    const { add, applications, holds } = await build(application({}), null);
    const result = await add.execute(pick);
    expect(result.data).toMatchObject({ requestSaved: true });
    expect(await applications.findDeviceRequestsByApplicationId('a1')).toHaveLength(1);
    expect(holds.recordPick).toHaveBeenCalledWith('a1', 'r-new', null, 2, true);
    expect(holds.requestChanged).toHaveBeenCalledWith('r-new', false);
  });

  it('voids an open checkout so the stale amount cannot be paid', async () => {
    const { add, payments } = await build(application({}), payment('pending'));
    await add.execute(pick);
    expect((await payments.findByReference('FPA-APP-1-1'))?.status).toBe('failed');
  });

  it('refuses once the order is paid, which the controller returns as 409', async () => {
    const { add, remove, applications } = await build(application({}), payment('paid'));
    await expect(add.execute(pick)).rejects.toBeInstanceOf(ApplicationNotEditableError);
    await expect(remove.execute({ applicationId: 'a1', applicationToken: 't', requestId: 'any' })).rejects.toBeInstanceOf(ApplicationNotEditableError);
    expect(await applications.findDeviceRequestsByApplicationId('a1')).toEqual([]);
  });

  it('leaves drafts as before: editable, no checkout voided and no gate row synced', async () => {
    const { add, holds } = await build(application({ status: 'draft', stage: 'application', tenantId: null }), null);
    await add.execute(pick);
    expect(holds.requestChanged).not.toHaveBeenCalled();
    expect(holds.assertRequestEditable).not.toHaveBeenCalled();
  });

  it('removes a line for an approved, unpaid application and drops its gate row', async () => {
    const { add, remove, applications, holds } = await build(application({}), null);
    await add.execute(pick);
    await remove.execute({ applicationId: 'a1', applicationToken: 't', requestId: 'r-new' });
    expect(await applications.findDeviceRequestsByApplicationId('a1')).toEqual([]);
    expect(holds.requestChanged).toHaveBeenCalledWith('r-new', true);
  });
});
