import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { orFallback } from '@shared/errors';
import { KycGate } from '../../../../kyc-gate';
import { ApproveOnboardingApplicationUseCase } from './decide-onboarding-application.use-cases';
import {
  INDEMNITY_AGREEMENT_REPOSITORY,
  type IndemnityAgreementRepository,
} from '@auth/onboarding/domain/indemnity-agreement.repository';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  ApplicationNotEditableError,
  assertApplicationEditable,
  missingDocumentTypes,
  requestedDeviceCount,
  vehiclesMissingDocuments,
} from '@auth/onboarding/domain/onboarding-application.support';
import {
  ONBOARDING_ADMIN_NOTIFIER,
  type OnboardingAdminNotifier,
} from '@auth/onboarding/domain/ports/onboarding-admin-notifier.port';
import {
  REGISTRATION_POLICY,
  assertRegistrationOpen,
  type RegistrationPolicy,
} from '@auth/onboarding/domain/ports/registration-policy.port';
import {
  ORGANIZATION_NAME_REGISTRY,
  applicationNameHolder,
  type OrganizationNameRegistry,
} from '@auth/onboarding/domain/organization-name-registry';
import { KycVerifications, LivenessSessions } from '@auth/kyc';
import { LIVENESS_MESSAGES } from './owner-operator-liveness.use-cases';
import {
  ID_CHECK_MESSAGES,
  OWNER_OPERATOR_ID_CHECK_REPOSITORY,
  identityCheckAtUpload,
  type OwnerOperatorIdCheckRepository,
} from '@auth/onboarding/domain/owner-operator-id-check';
import {
  VEHICLE_CHECK_REPOSITORY,
  vehicleChecksAtUpload,
  vehicleDocumentChecks,
  vehicleSubmitMessage,
  type VehicleCheckRepository,
} from '@auth/onboarding/domain/onboarding-vehicle-check';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import { onboardingVerificationRequest } from '../kyc-request';
import { loadApplicationView } from './support/load-application-view';
import { GetOnboardingApplicationUseCase } from './get-onboarding-application.use-case';
import { OnboardingDeviceInventoryService } from '../services/onboarding-device-inventory.service';

export class ApplicationIncompleteError extends Error {
  constructor(
    message: string,
    readonly details: {
      emailVerified: boolean;
      phoneVerified: boolean;
      missingDocuments: string[];
      vehiclesMissingDocuments: { vehicleId: string; registrationNumber: string; documentType: string }[];
      vehicleCount: number;
      requestedDevices: number;
      deviceAllocationComplete: boolean;
      inventoryShortfallAccepted: boolean;
      indemnitySigned: boolean;
      planSelected: boolean;
    },
  ) {
    super(message);
    this.name = 'ApplicationIncompleteError';
  }
}

@Injectable()
export class SubmitOnboardingApplicationUseCase {
  private readonly logger = new Logger(SubmitOnboardingApplicationUseCase.name);

  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
    @Inject(INDEMNITY_AGREEMENT_REPOSITORY)
    private readonly agreements: IndemnityAgreementRepository,
    @Inject(KycVerifications) private readonly verifications: KycVerifications,
    @Inject(ONBOARDING_ADMIN_NOTIFIER)
    private readonly adminNotifier: OnboardingAdminNotifier,
    @Inject(OnboardingDeviceInventoryService)
    private readonly inventory: OnboardingDeviceInventoryService,
    @Optional()
    @Inject(REGISTRATION_POLICY)
    private readonly registration?: RegistrationPolicy,
    @Inject(ORGANIZATION_NAME_REGISTRY)
    private readonly organizationNames?: OrganizationNameRegistry,
    @Optional()
    @Inject(OWNER_OPERATOR_ID_CHECK_REPOSITORY)
    private readonly idChecks?: OwnerOperatorIdCheckRepository,
    @Optional()
    @Inject(VEHICLE_CHECK_REPOSITORY)
    private readonly vehicleChecks?: VehicleCheckRepository,
    @Optional() @Inject(KycGate) private readonly kycGate?: KycGate,
    @Optional() @Inject(ApproveOnboardingApplicationUseCase) private readonly approve?: ApproveOnboardingApplicationUseCase,
    @Optional() @Inject(LivenessSessions) private readonly liveness?: LivenessSessions,
  ) {}

  async execute(applicationId: string, applicationToken: string) {
    const application = await this.getApplication.resolve(
      applicationId,
      applicationToken,
    );
    assertApplicationEditable(application);
    await assertRegistrationOpen(this.registration, application.applicantType);
    const kyc = (await this.kycGate?.mode(application.applicantType)) ?? 'checks';

    const [documents, vehicles, deviceRequests, signature] = await Promise.all([
      this.applications.findDocumentsByApplicationId(application.id),
      this.applications.findVehiclesByApplicationId(application.id),
      this.applications.findDeviceRequestsByApplicationId(application.id),
      this.agreements.findSignatureByApplicationId(application.id),
    ]);
    const stock = await this.inventory.availability();
    this.assertComplete(application, {
      missingDocuments: missingDocumentTypes(
        application.applicantType,
        documents,
        application.returningCustomer,
      ),
      vehiclesMissing: vehiclesMissingDocuments(
        application.applicantType,
        vehicles,
        documents,
        application.returningCustomer,
      ),
      vehicleCount: vehicles.length,
      requestedDevices: requestedDeviceCount(deviceRequests),
      confirmedAvailableQuantity: deviceRequests.length === 1 ? deviceRequests[0]?.confirmedAvailableQuantity ?? null : null,
      indemnitySigned: signature !== null,
      planSelected: application.m2mPlanCode !== null,
      inventoryTracked: stock.tracked,
      availableDevices: stock.availableQuantity,
    });

    await this.organizationNames?.claim(applicationNameHolder(application), application.organizationName);
    const idCheck = await identityCheckAtUpload(this.idChecks, application);
    // KYC switched off: a check refused earlier no longer blocks, the same as one never run.
    if (kyc === 'checks' && idCheck.state === 'not_cleared' && documents.some((document) => document.id === idCheck.check.documentId)) {
      throw new OnboardingValidationError(
        'identification_card',
        ID_CHECK_MESSAGES[idCheck.check.outcome === 'review' ? 'under_review' : 'not_verified'],
      );
    }
    if (application.applicantType === 'owner_operator' && kyc === 'checks' && this.liveness) {
      const liveness = await this.liveness.status({ type: 'application', id: application.id });
      if (liveness?.status !== 'passed') throw new OnboardingValidationError('liveness', LIVENESS_MESSAGES.not_passed);
    }
    const blocked = (await vehicleDocumentChecks(this.vehicleChecks, application, vehicles)).find(
      (entry) => entry.state === 'not_cleared' && documents.some((document) => document.id === entry.check.documentId),
    );
    if (kyc === 'checks' && blocked) {
      const vehicle = vehicles.find((entry) => entry.id === blocked.vehicleId);
      throw new OnboardingValidationError(blocked.check.documentType, vehicleSubmitMessage(blocked.check, vehicle?.registrationNumber ?? blocked.check.registrationNumber));
    }
    const vehicleChecks = await vehicleChecksAtUpload(this.vehicleChecks, application, vehicles);
    const clearedVehicles = new Set(vehicleChecks.filter((entry) => entry.state === 'cleared').map((entry) => entry.vehicleId));

    const now = new Date();
    // Only one submit wins the row; a double click or a decision taken meanwhile gets 409 before any side effect.
    if (!(await this.applications.transitionStatus(application.id, ['draft', 'changes_requested'], 'submitted', now))) {
      const current = await this.applications.findById(application.id);
      throw new ApplicationNotEditableError(current?.status ?? application.status);
    }
    const submitted: StoredOnboardingApplication = {
      ...application,
      status: 'submitted',
      submittedAt: now,
      // A resubmission clears the previous decision so the queue shows no stale reason.
      decisionReason: null,
      reviewedBy: null,
      reviewedAt: null,
      updatedAt: now,
    };
    await this.applications.save(submitted);

    // Started, not awaited: a vendor outage must not hold the submit; the verification sweep picks up a failed start.
    if (kyc === 'pass' && this.approve) {
      await this.approve.executeAsSystem(submitted.id);
      await this.adminNotifier.sendNewApplicationAlert({
        organizationName: application.organizationName,
        reference: application.reference,
        applicantType: application.applicantType,
        vehicleCount: vehicles.length,
        deviceCount: requestedDeviceCount(deviceRequests),
        automatedOutcome: 'approve',
      });
      const approved = (await this.applications.findById(submitted.id)) ?? submitted;
      return {
        status: true,
        message: 'Application submitted',
        data: {
          ...(await loadApplicationView(this.applications, approved)),
          automatedDecision: 'approve' as const,
        },
      };
    }

    await orFallback(
      async () => {
        const verification = await this.verifications.start(
          onboardingVerificationRequest(submitted, documents, vehicles, idCheck.state === 'cleared', clearedVehicles),
        );
        this.verifications.kick(verification.id);
      },
      undefined,
      (error) => this.logger.warn(`kyc_start_failed:${submitted.reference}:${error instanceof Error ? error.name : 'unknown'}`),
    );

    await this.adminNotifier.sendNewApplicationAlert({
      organizationName: application.organizationName,
      reference: application.reference,
      applicantType: application.applicantType,
      vehicleCount: vehicles.length,
      deviceCount: requestedDeviceCount(deviceRequests),
      automatedOutcome: 'in_progress',
    });

    return {
      status: true,
      message: 'Application submitted',
      data: {
        ...(await loadApplicationView(this.applications, submitted)),
        automatedDecision: 'in_progress',
      },
    };
  }

  private assertComplete(
    application: StoredOnboardingApplication,
    fleet: {
      missingDocuments: string[];
      vehiclesMissing: {
        vehicleId: string;
        registrationNumber: string;
        documentType: string;
      }[];
      vehicleCount: number;
      requestedDevices: number;
      confirmedAvailableQuantity: number | null;
      indemnitySigned: boolean;
      planSelected: boolean;
      inventoryTracked: boolean;
      availableDevices: number;
    },
  ): void {
    const emailVerified = application.emailVerifiedAt !== null;
    const phoneVerified = application.phoneVerifiedAt !== null;

    // Devices may be fewer than vehicles only after an accepted stock shortfall, never more; these flags spare clients that logic.
    const inventoryShortfallAccepted =
      fleet.inventoryTracked &&
      fleet.confirmedAvailableQuantity !== null &&
      fleet.requestedDevices === fleet.confirmedAvailableQuantity;
    const deviceAllocationComplete =
      fleet.requestedDevices === fleet.vehicleCount ||
      (fleet.requestedDevices < fleet.vehicleCount && inventoryShortfallAccepted);

    const reasons: string[] = [];
    if (!emailVerified) reasons.push('the business email is not verified');
    if (!phoneVerified) reasons.push('the phone number is not verified');
    if (!fleet.planSelected) reasons.push('no M2M licence plan was chosen');
    if (application.telecomMasterNumberType === 'existing' && !application.telecomMasterMsisdn) {
      reasons.push('no valid MTN number was given for the Telecom Master');
    }
    if (!fleet.indemnitySigned) {
      reasons.push('the indemnity agreement is not signed');
    }
    if (fleet.vehicleCount === 0) reasons.push('no vehicles have been added');
    if (fleet.missingDocuments.length > 0) {
      reasons.push(
        `${fleet.missingDocuments.length} required document(s) are missing`,
      );
    }
    if (fleet.vehiclesMissing.length > 0) {
      reasons.push(
        `${fleet.vehiclesMissing.length} vehicle document(s) are missing`,
      );
    }
    // Every device is fitted to one vehicle.
    if (fleet.requestedDevices > fleet.vehicleCount) {
      reasons.push(
        `${fleet.requestedDevices} devices were requested for ${fleet.vehicleCount} vehicle(s)`,
      );
    }
    if (fleet.requestedDevices < fleet.vehicleCount && !inventoryShortfallAccepted) {
      reasons.push(
        `device and SIM allocation must equal ${fleet.vehicleCount} vehicle(s) unless the disclosed inventory shortfall was explicitly accepted`,
      );
    }
    if (reasons.length === 0) return;

    throw new ApplicationIncompleteError(
      `This application cannot be submitted yet: ${reasons.join(', ')}`,
      {
        emailVerified,
        phoneVerified,
        missingDocuments: fleet.missingDocuments,
        vehiclesMissingDocuments: fleet.vehiclesMissing,
        vehicleCount: fleet.vehicleCount,
        requestedDevices: fleet.requestedDevices,
        deviceAllocationComplete,
        inventoryShortfallAccepted,
        indemnitySigned: fleet.indemnitySigned,
        planSelected: fleet.planSelected,
      },
    );
  }
}

@Injectable()
export class GetOnboardingApplicationStatusUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
    @Inject(INDEMNITY_AGREEMENT_REPOSITORY)
    private readonly agreements: IndemnityAgreementRepository,
    @Inject(ONBOARDING_ADMIN_NOTIFIER)
    private readonly adminNotifier: OnboardingAdminNotifier,
  ) {}

  async execute(applicationId: string, applicationToken: string) {
    const application = await this.getApplication.resolve(
      applicationId,
      applicationToken,
    );
    const documents = await this.applications.findDocumentsByApplicationId(
      application.id,
    );

    const submitted = application.submittedAt !== null;
    const decided =
      application.status === 'approved' || application.status === 'rejected';

    return {
      status: true,
      message: 'success',
      data: {
        reference: application.reference,
        applicationStatus: application.status,
        stage: application.stage,
        decisionReason: application.decisionReason,
        submittedAt: application.submittedAt?.toISOString() ?? null,
        // Mirrors the timeline on the submitted screen.
        timeline: [
          { key: 'application_submitted', label: 'Application submitted', complete: submitted },
          { key: 'organization_details_received', label: 'Organization details received', complete: submitted },
          {
            key: 'documents_received',
            label: 'Documents received',
            complete:
              submitted &&
              missingDocumentTypes(application.applicantType, documents, application.returningCustomer)
                .length === 0,
          },
          {
            key: 'application_review',
            label: 'Application review',
            complete: decided,
            inProgress: submitted && !decided,
          },
        ],
        documents: documents.map((document) => ({
          documentType: document.documentType,
          status: document.status,
          rejectionReason: document.rejectionReason,
        })),
      },
    };
  }
}
