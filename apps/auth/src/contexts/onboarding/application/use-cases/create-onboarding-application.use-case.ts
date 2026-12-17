import { Inject, Injectable, Optional } from '@nestjs/common';
import { EmailPolicy } from '../../../../email-policy';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import { joinPersonName } from '@auth/kyc';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '@auth/session/domain/ports/user-repository.port';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import {
  IDENTITY_CLAIM_REPOSITORY,
  type IdentityClaimRepository,
} from '@auth/onboarding/domain/identity-claim.repository';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type OnboardingApplicantType,
  type StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  BusinessEmailInUseError,
  generateApplicationReference,
  generateApplicationToken,
  hashApplicationToken,
  toApplicationView,
} from '@auth/onboarding/domain/onboarding-application.support';
import {
  validateApplicantType,
  validateBusinessEmail,
  validateContactFullName,
  validatePersonNamePart,
  validateContactRole,
  validateIdentificationNumber,
  validateIdentificationType,
  validateLocation,
  validateNigerianPhone,
  validateOrganizationName,
  validateRcNumber,
  validateTaxIdentificationNumber,
  OnboardingValidationError,
} from '@auth/onboarding/domain/onboarding-application.validation';
import { normalizeMtnNumber } from '@auth/sims/application/use-cases/telecom-master.use-cases';
import {
  REGISTRATION_POLICY,
  assertRegistrationOpen,
  type RegistrationPolicy,
} from '@auth/onboarding/domain/ports/registration-policy.port';
import { enforceIdentityClaims } from './support/enforce-identity-claims';
import {
  ORGANIZATION_NAME_REGISTRY,
  type OrganizationNameRegistry,
} from '@auth/onboarding/domain/organization-name-registry';
import { resolveBillingCycle, resolveM2mPlanCode } from './support/resolve-m2m-plan';

export type CreateOnboardingApplicationCommand = {
  applicantType: unknown;
  /** An existing MTN customer; omitted on update keeps the current value. */
  returningCustomer?: unknown;
  organizationName: unknown;
  businessEmail: unknown;
  organizationPhone: unknown;
  contactFullName: unknown;
  contactFirstName?: unknown;
  contactMiddleName?: unknown;
  contactLastName?: unknown;
  contactRole?: unknown;
  streetAddress: unknown;
  lga?: unknown;
  city: unknown;
  state: unknown;
  rcNumber?: unknown;
  taxIdentificationNumber?: unknown;
  identificationType?: unknown;
  identificationNumber?: unknown;
  m2mPlanCode?: unknown;
  billingCycle?: unknown;
  telecomMasterNumberType?: unknown;
  telecomMasterMsisdn?: unknown;
};

@Injectable()
export class CreateOnboardingApplicationUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(USER_REPOSITORY)
    private readonly users: UserRepository,
    @Inject(ID_GENERATOR)
    private readonly idGenerator: IdGenerator,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY)
    private readonly plans: M2mLicensePlanRepository,
    @Inject(IDENTITY_CLAIM_REPOSITORY)
    private readonly identityClaims: IdentityClaimRepository,
    @Inject(ORGANIZATION_NAME_REGISTRY)
    private readonly organizationNames?: OrganizationNameRegistry,
    @Optional()
    @Inject(REGISTRATION_POLICY)
    private readonly registration?: RegistrationPolicy,
    @Optional() @Inject(EmailPolicy) private readonly emailPolicy?: EmailPolicy,
  ) {}

  async execute(command: CreateOnboardingApplicationCommand) {
    const details = validateApplicationDetails(command);
    await assertRegistrationOpen(this.registration, details.applicantType);
    await this.emailPolicy?.assertAllowed(details.businessEmail);
    const m2mPlanCode = await resolveM2mPlanCode(this.plans, command.m2mPlanCode);
    const billingCycle = await resolveBillingCycle(this.plans, m2mPlanCode, command.billingCycle, 'annual');
    await this.assertEmailIsFree(details.businessEmail);

    const now = new Date();
    const token = generateApplicationToken();
    const application: StoredOnboardingApplication = {
      id: this.idGenerator.generate(),
      reference: generateApplicationReference(),
      tokenHash: hashApplicationToken(token),
      ...details,
      m2mPlanCode,
      billingCycle,
      billingEmail: null,
      billingEmailVerifiedAt: null,
      emailVerifiedAt: null,
      phoneVerifiedAt: null,
      status: 'draft',
      stage: 'application',
      submittedAt: null,
      reviewedBy: null,
      reviewedAt: null,
      decisionReason: null,
      tenantId: null,
      setupLinkStatus: null,
      setupLinkSentAt: null,
      setupLinkError: null,
      setupLinkAttempts: 0,
      returningCustomer: command.returningCustomer === true,
      fulfilment: null,
      createdAt: now,
      updatedAt: now,
    };

    await enforceIdentityClaims(this.identityClaims, this.applications, application, this.organizationNames);
    await this.applications.save(application);

    return {
      status: true,
      message: 'Application started',
      data: {
        // Returned once. It is the only credential the applicant has, and it
        // is what stops application ids being walked by a stranger.
        applicationToken: token,
        ...toApplicationView(application, []),
      },
    };
  }

  private async assertEmailIsFree(businessEmail: string): Promise<void> {
    const existingUser = await this.users.findByEmail(businessEmail, 'tenant');
    if (existingUser) throw new BusinessEmailInUseError();

    const liveApplication =
      await this.applications.findLiveByBusinessEmail(businessEmail);
    if (liveApplication) throw new BusinessEmailInUseError();
  }
}

export function validateApplicationDetails(
  command: CreateOnboardingApplicationCommand,
  stored?: StoredOnboardingApplication,
) {
  const applicantType = validateApplicantType(command.applicantType);
  const contact = validateContactName(applicantType, command);
  return {
    applicantType,
    // An owner operator is an individual: their organization carries their own name.
    organizationName: validateOrganizationName(
      applicantType === 'owner_operator' ? contact.contactFullName : command.organizationName,
    ),
    businessEmail: validateBusinessEmail(command.businessEmail),
    organizationPhone: validateNigerianPhone(
      command.organizationPhone,
      'organizationPhone',
    ),
    ...contact,
    contactRole: validateContactRole(command.contactRole),
    ...validateLocation(command, stored),
    rcNumber: validateRcNumber(command.rcNumber),
    taxIdentificationNumber: validateTaxIdentificationNumber(
      command.taxIdentificationNumber,
    ),
    identificationType: validateIdentificationType(command.identificationType),
    identificationNumber: validateIdentificationNumber(
      command.identificationNumber,
    ),
    ...validateTelecomMaster(command.telecomMasterNumberType, command.telecomMasterMsisdn),
  };
}

/**
 * An owner operator who sends the name by role gets it stored by role, and the full name
 * is rebuilt from it so the two cannot disagree. Everyone else keeps the one full name.
 */
function validateContactName(
  applicantType: OnboardingApplicantType,
  command: CreateOnboardingApplicationCommand,
): Pick<StoredOnboardingApplication, 'contactFullName' | 'contactFirstName' | 'contactMiddleName' | 'contactLastName'> {
  const hasParts = command.contactFirstName !== undefined || command.contactLastName !== undefined;
  if (applicantType !== 'owner_operator' || !hasParts) {
    return {
      contactFullName: validateContactFullName(command.contactFullName),
      contactFirstName: null,
      contactMiddleName: null,
      contactLastName: null,
    };
  }
  const parts = {
    first: validatePersonNamePart(command.contactFirstName, 'contactFirstName', 'First name', true) as string,
    middle: validatePersonNamePart(command.contactMiddleName, 'contactMiddleName', 'Middle name', false),
    last: validatePersonNamePart(command.contactLastName, 'contactLastName', 'Last name', true) as string,
  };
  return {
    contactFullName: validateContactFullName(joinPersonName(parts)),
    contactFirstName: parts.first,
    contactMiddleName: parts.middle,
    contactLastName: parts.last,
  };
}

/** The number is kept only with 'existing'; usability (taken, device SIM) is checked at verify and approval. */
function validateTelecomMaster(
  numberType: unknown,
  msisdn: unknown,
): Pick<StoredOnboardingApplication, 'telecomMasterNumberType' | 'telecomMasterMsisdn'> {
  const type = String(numberType ?? '').trim();
  if (type === '') return { telecomMasterNumberType: null, telecomMasterMsisdn: null };
  if (type !== 'existing' && type !== 'new') {
    throw new OnboardingValidationError(
      'telecomMasterNumberType',
      'Telecom Master number type must be one of: existing, new',
    );
  }
  if (type === 'new') return { telecomMasterNumberType: 'new', telecomMasterMsisdn: null };
  const normalized = normalizeMtnNumber(String(msisdn ?? ''));
  if (!normalized) {
    throw new OnboardingValidationError('telecomMasterMsisdn', 'Enter a valid MTN mobile number.');
  }
  return { telecomMasterNumberType: 'existing', telecomMasterMsisdn: normalized };
}
