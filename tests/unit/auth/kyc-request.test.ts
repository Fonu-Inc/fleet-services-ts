import { describe, expect, it } from 'vitest';
import { onboardingVerificationRequest } from '@auth/onboarding/application/kyc-request';
import type {
  StoredOnboardingApplication,
  StoredOnboardingApplicationDocument,
  StoredOnboardingApplicationVehicle,
} from '@auth/onboarding/domain/onboarding-application.repository';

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

function document(
  overrides: Partial<StoredOnboardingApplicationDocument> = {},
): StoredOnboardingApplicationDocument {
  return {
    id: 'doc-1',
    applicationId: 'app-1',
    vehicleId: null,
    documentType: 'identification_card',
    fileKey: 'private/onboarding/doc-1',
    mimeType: 'image/jpeg',
    originalName: 'id.jpg',
    sizeBytes: 1024,
    uploadedAt: NOW,
    createdAt: NOW,
    ...overrides,
  } as StoredOnboardingApplicationDocument;
}

function vehicle(
  overrides: Partial<StoredOnboardingApplicationVehicle> = {},
): StoredOnboardingApplicationVehicle {
  return {
    id: 'veh-1',
    applicationId: 'app-1',
    registrationNumber: 'ABC-123-XY',
    chassisNumber: 'CHASSIS1',
    make: 'Toyota',
    model: 'Hiace',
    year: 2019,
    capacity: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  } as StoredOnboardingApplicationVehicle;
}

describe('onboardingVerificationRequest', () => {
  it('asks for the owner operator checks and carries the identity card', () => {
    const request = onboardingVerificationRequest(
      application(),
      [document()],
      [vehicle()],
    );

    expect(request).toMatchObject({
      subjectType: 'onboarding_application',
      subjectId: 'app-1',
      checks: ['identity', 'vehicle_registration'],
      identificationType: 'nin',
      identificationNumber: '12345678901',
      identificationDocument: {
        documentId: 'doc-1',
        fileKey: 'private/onboarding/doc-1',
        documentType: 'identification_card',
      },
    });
  });

  it('asks for the enterprise checks and carries the CAC document', () => {
    const request = onboardingVerificationRequest(
      application({
        applicantType: 'enterprise',
        rcNumber: 'RC1234567',
        taxIdentificationNumber: 'TIN123',
      }),
      [
        document({
          id: 'doc-2',
          documentType: 'cac_document',
          fileKey: 'private/onboarding/doc-2',
        }),
      ],
      [vehicle()],
    );

    expect(request.checks).toEqual([
      'cac_registration',
      'tax_identification',
      'vehicle_registration',
    ]);
    expect(request.identificationDocument).toMatchObject({
      documentId: 'doc-2',
      documentType: 'cac_document',
    });
  });

  it('sends no document when the one worth reading is missing', () => {
    const request = onboardingVerificationRequest(
      application(),
      [document({ documentType: 'utility_bill' })],
      [vehicle()],
    );

    expect(request.identificationDocument).toBeNull();
  });

  it('keeps a document already used for another applicant type out', () => {
    const request = onboardingVerificationRequest(
      application({ applicantType: 'enterprise', rcNumber: 'RC1234567' }),
      [document({ documentType: 'identification_card' })],
      [vehicle()],
    );

    expect(request.identificationDocument).toBeNull();
  });

  it('checks only the vehicles that came with a licence', () => {
    const request = onboardingVerificationRequest(
      application(),
      [
        document(),
        document({
          id: 'doc-3',
          vehicleId: 'veh-2',
          documentType: 'vehicle_license',
        }),
      ],
      [
        vehicle(),
        vehicle({ id: 'veh-2', registrationNumber: 'DEF-456-ZZ' }),
        vehicle({ id: 'veh-3', registrationNumber: 'GHI-789-AA' }),
      ],
    );

    expect(request.vehicles).toEqual([
      {
        registrationNumber: 'DEF-456-ZZ',
        chassisNumber: 'CHASSIS1',
        expectedOwnerName: 'Jane Doe',
      },
    ]);
  });

  it('names the company as the owner an enterprise vehicle should show', () => {
    const request = onboardingVerificationRequest(
      application({ applicantType: 'enterprise', organizationName: 'Arne Ltd' }),
      [document({ documentType: 'vehicle_license', vehicleId: 'veh-1' })],
      [vehicle()],
    );

    expect(request.vehicles?.[0].expectedOwnerName).toBe('Arne Ltd');
  });
});
