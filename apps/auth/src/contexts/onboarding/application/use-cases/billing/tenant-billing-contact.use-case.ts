import { Inject, Injectable } from '@nestjs/common';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { success } from './billing-views';

export type TenantBillingContact = {
  /** The person for an owner operator, the organization otherwise. */
  name: string | null;
  /** Who to address it to inside an organization; null for an owner operator. */
  attention: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
};

const clean = (value: string | null | undefined) => value?.trim() || null;

export function billingContactOf(application: StoredOnboardingApplication | null): TenantBillingContact {
  if (!application) return { name: null, attention: null, email: null, phone: null, address: null };
  const individual = application.applicantType === 'owner_operator';
  const address = [application.streetAddress, application.lga, application.city, application.state]
    .map(clean)
    .filter((part, i, all): part is string => !!part && all.indexOf(part) === i)
    .join(', ');
  return {
    name: individual ? clean(application.contactFullName) : clean(application.organizationName) ?? clean(application.contactFullName),
    attention: individual ? null : clean(application.contactFullName),
    email: clean(application.billingEmail) ?? clean(application.businessEmail),
    phone: clean(application.organizationPhone),
    address: address || null,
  };
}

/** Who invoices and receipts are billed to, from the tenant's latest application. */
@Injectable()
export class GetTenantBillingContactUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
  ) {}

  async execute(tenantId: string) {
    return success(billingContactOf(await this.applications.findLatestByTenantId(tenantId)));
  }
}
