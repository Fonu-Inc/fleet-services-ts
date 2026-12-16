import { describe, expect, it, vi } from 'vitest';
import { FleetInstallationAdapter } from '../../../apps/auth/src/contexts/installation/infrastructure/connectivity/fleet-installation.adapter';
import { InMemoryOnboardingVehicleCheckRepository } from '../../../apps/auth/src/contexts/onboarding/infrastructure/persistence/in-memory-onboarding-vehicle-check.repository';
import type { StoredVehicleCheck } from '../../../apps/auth/src/contexts/onboarding/domain/onboarding-vehicle-check';

const VEHICLE = {
  id: 'app-veh-1', registrationNumber: 'KJA 123-AB', vehicleType: 'truck', make: 'MAN', model: 'TGS', year: 2020, chassisNumber: null, color: null,
};

function check(overrides: Partial<StoredVehicleCheck>): StoredVehicleCheck {
  return {
    id: 'c', applicationId: 'app-1', vehicleId: 'app-veh-1', documentId: 'd', documentType: 'vehicle_license', applicationReference: 'APP',
    applicantType: 'owner_operator', outcome: 'passed', reason: null, summary: '', mismatchedFields: [], registrationNumber: 'KJA123AB',
    make: 'MAN', model: 'TGS', chassisNumber: null, engineNumber: null, expectedOwner: 'Jane', licencePlate: 'KJA123AB', licenceMake: null,
    licenceModel: null, licenceOwner: null, licenceExpiry: '2027-05-01', registryOwner: null, provider: null, steps: [], fileKey: null,
    fileName: null, mimeType: null, applicantName: 'Jane', email: 'j@x.ng', phone: '+234', verifiedBy: null, verifiedAt: null,
    createdAt: new Date('2026-11-01T10:00:00Z'), ...overrides,
  };
}

describe('FleetInstallationAdapter.handOver', () => {
  it('carries the newest passed check of each paper with an expiry', async () => {
    const checks = new InMemoryOnboardingVehicleCheckRepository();
    await checks.save(check({ id: 'old', licenceExpiry: '2026-12-01', createdAt: new Date('2026-10-01T10:00:00Z') }));
    await checks.save(check({ id: 'new' }));
    await checks.save(check({ id: 'failed', outcome: 'failed', licenceExpiry: '2030-01-01', createdAt: new Date('2026-11-02T10:00:00Z') }));
    await checks.save(check({ id: 'rwc', documentType: 'roadworthiness_certificate', licenceExpiry: '2027-02-01' }));
    await checks.save(check({ id: 'other-plate', documentType: 'roadworthiness_certificate', registrationNumber: 'LAG999ZZ', createdAt: new Date('2026-11-03T10:00:00Z') }));
    const fleet = { handOverInstalledUnit: vi.fn(async () => ({ ok: true as const })) };

    await new FleetInstallationAdapter(fleet as never, checks).handOver('tenant-1', { deviceId: 'dev-1', vehicle: VEHICLE });

    const sent = (fleet.handOverInstalledUnit.mock.calls[0] as unknown[])[1] as { vehicle: { papers: unknown[] } };
    expect(sent.vehicle.papers).toEqual([{ documentType: 'vehicle_license', expiryDate: '2027-05-01' }]);
  });
});
