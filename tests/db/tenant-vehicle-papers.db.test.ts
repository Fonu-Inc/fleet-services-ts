import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StoredVehicleCheck } from '@auth/onboarding/domain/onboarding-vehicle-check';
import { SqlOnboardingVehicleCheckRepository } from '@auth/onboarding/infrastructure/persistence/sql-onboarding-vehicle-check.repository';
import { SqlOwnerOperatorIdCheckRepository } from '@auth/onboarding/infrastructure/persistence/sql-owner-operator-id-check.repository';
import { dbEnabled, getConfig, getOrm } from './helper';

describe.skipIf(!dbEnabled)('papers of a tenant with no onboarding application (PostgreSQL)', () => {
  let orm: Awaited<ReturnType<typeof getOrm>>;
  const config = { db: getConfig(), persistence: { backend: 'mikro-orm' } } as never;
  const checks = new SqlOnboardingVehicleCheckRepository(config);
  const review = new SqlOwnerOperatorIdCheckRepository(config);

  beforeAll(async () => { orm = await getOrm(); });
  afterAll(async () => { await orm?.close(); });

  const check = (tenantId: string, overrides: Partial<StoredVehicleCheck> = {}): StoredVehicleCheck => ({
    id: randomUUID(), applicationId: null, vehicleId: randomUUID(), documentId: randomUUID(), documentType: 'proof_of_ownership',
    applicationReference: '', applicantType: 'owner_operator', outcome: 'review', reason: 'owner_mismatch', summary: 'No owner name on file.',
    mismatchedFields: [], mismatches: [], registrationNumber: 'KJA123AB', make: 'Lexus', model: 'RX350', chassisNumber: null,
    engineNumber: null, expectedOwner: '', licencePlate: 'KJA123AB', licenceMake: null, licenceModel: null, licenceOwner: 'ADA OBI',
    licenceExpiry: null, registryOwner: null, provider: null, steps: [], fileKey: 'k', fileName: 'paper.png', mimeType: 'image/png',
    applicantName: 'Ada Haulage', email: `${tenantId}@example.test`, phone: '', verifiedBy: null, verifiedAt: null,
    createdAt: new Date(), tenantId, fileHash: randomUUID().replace(/-/g, ''), ...overrides,
  } as StoredVehicleCheck);

  it('stores a check with no application and lists it for review under its tenant', async () => {
    const tenantId = randomUUID();
    const first = check(tenantId);
    await checks.save(first);
    await checks.save(check(tenantId, { documentType: 'vehicle_license', outcome: 'passed', reason: null, vehicleId: first.vehicleId }));

    expect((await checks.attemptsForTenant(tenantId)).map((c) => c.applicationId)).toEqual([null, null]);
    const found = await review.listApplicants({ q: `${tenantId}@example.test` }, 10);
    expect(found.items).toHaveLength(1);
    expect(found.items[0]).toMatchObject({ applicationId: null, tenantId, applicantType: 'owner_operator' });
    expect(found.items[0].vehicles).toHaveLength(2);

    await checks.save({ ...first, verifiedAt: new Date(), verifiedBy: { id: 'staff', email: 'staff@example.test' } });
    expect((await checks.latestForTenantVehicles(tenantId, [first.vehicleId])).every((c) => c.outcome === 'passed' || c.verifiedAt)).toBe(true);
  });
});
