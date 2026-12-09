import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import {
  KYB_VERIFICATION,
  type KybCheckResult,
  type KybVerification,
  type KybVerificationCheck,
  type KycIdentificationType,
} from '@auth/kyc';
import type { KycCheck, KycVerdict, KycVerifier, StoredKyc } from '../domain/kyc';

const CHECK_LABELS: Record<KybVerificationCheck, string> = {
  cac_registration: 'CAC registration',
  tax_identification: 'TIN',
  identity: 'ID',
  vehicle_registration: 'vehicle registration',
};

function identificationTypeOf(idType: unknown): KycIdentificationType | null {
  switch (idType) {
    case 'nin':
    case 'drivers_licence':
      return idType;
    case 'international_passport':
      return 'passport';
    default:
      return null;
  }
}

const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** Asks the KYC registries about a partner's company or an installer's ID. */
@Injectable()
export class RegistryKycVerifier implements KycVerifier {
  constructor(
    @Inject(KYB_VERIFICATION) private readonly registries: KybVerification,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async verify(record: StoredKyc): Promise<KycVerdict> {
    if (!this.config.kyc.devicePartnerChecksEnabled) return { status: 'verified', reason: null };
    const context = { subjectType: record.subjectType, subjectId: record.subjectId };
    const f = record.fields;
    const checks: Promise<KybCheckResult>[] = [];

    if (record.subjectType === 'partner') {
      const organizationName = textOf(f.companyName);
      checks.push(this.registries.verifyCacRegistration({ rcNumber: textOf(f.cacNumber), organizationName }, context));
      if (textOf(f.tin)) {
        checks.push(this.registries.verifyTaxIdentification({ taxIdentificationNumber: textOf(f.tin), organizationName }, context));
      }
    } else {
      const identificationType = identificationTypeOf(f.idType);
      if (!identificationType) return { status: 'manual_review', reason: 'This ID type cannot be checked automatically.' };
      const contactFullName = [f.firstName, f.middleName, f.lastName].map(textOf).filter(Boolean).join(' ');
      checks.push(this.registries.verifyIdentity({ identificationType, identificationNumber: textOf(f.idNumber), contactFullName }, context));
    }

    return verdictOf(await Promise.all(checks));
  }
}

// Reasons name the check only: summaries quote registry values the applicant must not see.
function verdictOf(results: KybCheckResult[]): KycVerdict {
  const labels = (verdicts: string[]) =>
    results.filter((r) => verdicts.includes(r.verdict)).map((r) => CHECK_LABELS[r.check]);
  const checks: KycCheck[] = results.map((r) => ({ check: r.check, label: CHECK_LABELS[r.check], verdict: r.verdict }));
  const failed = labels(['mismatch', 'not_found']);
  if (failed.length) return { status: 'rejected', reason: `The ${failed.join(' and ')} details do not match the registry.`, checks };
  const unchecked = labels(['unavailable']);
  if (unchecked.length) return { status: 'manual_review', reason: `The ${unchecked.join(' and ')} could not be checked automatically.`, checks };
  return { status: 'verified', reason: null, checks };
}
