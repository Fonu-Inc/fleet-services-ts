import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { KycGate } from '../../../../kyc-gate';
import { AppConfigService } from '@shared/config';
import {
  DOCUMENT_EXTRACTOR,
  KYB_VERIFICATION,
  KYC_IDENTIFICATION_TYPES,
  NO_REGISTRY_FOR_CHECK,
  joinPersonName,
  maskIdentifier,
  PERSON_NAME_PART_LABEL,
  personNamePartMismatch,
  personNamesMatch,
  type PersonNamePart,
  type PersonNameParts,
  type DocumentExtraction,
  type DocumentExtractor,
  type ExtractionField,
  type KybCheckResult,
  type KybVerification,
} from '@auth/kyc';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type StoredOnboardingApplication,
  type StoredOnboardingApplicationDocument,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  IDENTITY_CLAIM_REPOSITORY,
  type IdentityClaimRepository,
} from '@auth/onboarding/domain/identity-claim.repository';
import { blockingIdentityConflicts } from '@auth/onboarding/application/use-cases/support/enforce-identity-claims';
import {
  OWNER_OPERATOR_ID_CHECK_REPOSITORY,
  type IdCheckOutcome,
  type IdCheckReason,
  type IdCheckStep,
  type OwnerOperatorIdCheckRepository,
  type StoredOwnerOperatorIdCheck,
} from '@auth/onboarding/domain/owner-operator-id-check';

export const OCR_CONFIDENCE_FLOOR = 0.6;

type Draft = {
  outcome: IdCheckOutcome;
  reason: IdCheckReason | null;
  summary: string;
  steps: IdCheckStep[];
  identificationNumber: string | null;
  cardName: string | null;
  registryName: string | null;
  provider: string | null;
};

/**
 * Reads an owner operator's ID card, compares the printed name with the application,
 * then asks the registry. Every attempt is stored, pass or fail.
 */
@Injectable()
export class OwnerOperatorIdCheckService {
  private readonly logger = new Logger(OwnerOperatorIdCheckService.name);

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(DOCUMENT_EXTRACTOR) private readonly extractor: DocumentExtractor,
    @Inject(KYB_VERIFICATION) private readonly registry: KybVerification,
    @Inject(OWNER_OPERATOR_ID_CHECK_REPOSITORY) private readonly checks: OwnerOperatorIdCheckRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Optional() @Inject(KycGate) private readonly kycGate?: KycGate,
    @Optional() @Inject(IDENTITY_CLAIM_REPOSITORY) private readonly identityClaims?: IdentityClaimRepository,
    @Optional() @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications?: OnboardingApplicationRepository,
  ) {}

  /** The full number read off the card travels back only on a pass, for the application row. */
  async run(
    application: StoredOnboardingApplication,
    document: StoredOnboardingApplicationDocument,
    bytes: Buffer,
  ): Promise<{ check: StoredOwnerOperatorIdCheck; identificationNumber: string | null }> {
    const draft = await this.evaluate(application, document, bytes);
    const check: StoredOwnerOperatorIdCheck = {
      id: this.ids.generate(),
      applicationId: application.id,
      documentId: document.id,
      applicationReference: application.reference,
      outcome: draft.outcome,
      reason: draft.reason,
      summary: draft.summary,
      identificationType: application.identificationType,
      identificationNumber: draft.identificationNumber ? maskIdentifier(draft.identificationNumber) : null,
      applicantName: application.contactFullName,
      cardName: draft.cardName,
      registryName: draft.registryName,
      provider: draft.provider,
      steps: draft.steps,
      fileKey: document.fileKey,
      fileName: document.documentName,
      mimeType: document.mimeType,
      email: application.businessEmail,
      phone: application.organizationPhone,
      verifiedBy: null,
      verifiedAt: null,
      createdAt: new Date(),
    };
    await this.checks.save(check);
    if (check.reason) this.logger.warn(`owner_operator_id_check_${check.outcome}:${application.reference}:${check.reason}`);
    return { check, identificationNumber: check.outcome === 'failed' ? null : draft.identificationNumber };
  }

  private async idNumberInUse(applicationId: string, number: string): Promise<boolean> {
    if (!this.identityClaims || !this.applications) return false;
    const conflicts = await blockingIdentityConflicts(
      this.identityClaims,
      this.applications,
      [{ claimType: 'identification_number', claimValue: number }],
      applicationId,
    );
    return conflicts.length > 0;
  }

  private async evaluate(
    application: StoredOnboardingApplication,
    document: StoredOnboardingApplicationDocument,
    bytes: Buffer,
  ): Promise<Draft> {
    const draft: Draft = {
      outcome: 'passed',
      reason: null, summary: '', steps: [], identificationNumber: null, cardName: null, registryName: null, provider: null,
    };
    const fail = (reason: IdCheckReason, summary: string): Draft => ({ ...draft, outcome: 'failed', reason, summary });
    const review = (summary: string): Draft => {
      draft.steps.push({ step: 'registry', verdict: 'unavailable', summary, provider: draft.provider });
      return { ...draft, outcome: 'review', reason: 'registry_unsupported', summary };
    };

    if ((await this.kycGate?.mode('owner_operator')) === 'pass') {
      const summary = 'Owner operator KYC is switched off: passed without checks.';
      draft.steps.push({ step: 'registry', verdict: 'passed', summary, provider: null });
      return { ...draft, summary };
    }

    if (!this.config.documentExtraction.serviceUrl) {
      draft.steps.push({ step: 'ocr', verdict: 'unavailable', summary: 'Document reader not configured.', provider: null });
      return fail('reader_not_configured', 'Document reader not configured.');
    }

    const extraction = await this.extractor.extract({
      documentId: document.id,
      documentType: 'identification_card',
      mimeType: document.mimeType,
      bytes,
    });
    if (extraction.outcome === 'unavailable') {
      draft.steps.push({ step: 'ocr', verdict: 'unavailable', summary: `Document reader unavailable (${extraction.engineVersion}).`, provider: extraction.engine });
      return fail('reader_unavailable', `Document reader unavailable (${extraction.engineVersion}).`);
    }

    const cardParts = readCardNameParts(extraction);
    const cardName = readConfident(extraction, 'full_name') ?? (cardParts ? joinPersonName(cardParts) : null);
    const number = normalizeIdNumber(readConfident(extraction, 'identification_number'));
    draft.cardName = cardName;
    draft.identificationNumber = number;
    if (extraction.outcome === 'rejected' || !cardName || !number) {
      const missing = [!cardName && 'name', !number && 'ID number'].filter(Boolean).join(' and ');
      const summary = extraction.outcome === 'rejected'
        ? 'The document reader refused the file.'
        : `The ${missing} could not be read with enough confidence.`;
      draft.steps.push({ step: 'ocr', verdict: 'failed', summary, provider: extraction.engine });
      return fail('unreadable', summary);
    }
    draft.steps.push({ step: 'ocr', verdict: 'passed', summary: `Read the name and ID number ${maskIdentifier(number)}.`, provider: extraction.engine });

    // Before the name match and the paid registry call, so a reused ID is refused whatever name it carries.
    if (await this.idNumberInUse(application.id, number)) {
      return fail('duplicate_id', `ID number ${maskIdentifier(number)} is already on another live application.`);
    }

    const applicantParts = applicationNameParts(application);
    if (applicantParts && cardParts) {
      const part = personNamePartMismatch(applicantParts, cardParts);
      if (part) {
        const label = PERSON_NAME_PART_LABEL[part];
        const summary = `The ${label} on the card reads "${cardParts[part] ?? ''}", the application says "${applicantParts[part] ?? ''}".`;
        draft.steps.push({
          step: 'name_match',
          verdict: 'failed',
          summary,
          provider: null,
          applicantMessage: namePartMismatchMessage(part, cardParts, applicantParts),
        });
        return fail('name_mismatch', summary);
      }
    } else if (!personNamesMatch(application.contactFullName, cardName)) {
      const summary = `The card reads "${cardName}", the application says "${application.contactFullName}".`;
      draft.steps.push({ step: 'name_match', verdict: 'failed', summary, provider: null });
      return fail('name_mismatch', summary);
    }
    draft.steps.push({ step: 'name_match', verdict: 'passed', summary: 'The name on the card matches the application.', provider: null });

    const type = KYC_IDENTIFICATION_TYPES.find((candidate) => candidate === application.identificationType);
    if (!type) return review('No registry checks this ID type. An admin compares the card with the application.');
    const result = await this.registry.verifyIdentity(
      {
        identificationType: type,
        identificationNumber: number,
        contactFullName: application.contactFullName,
        ...(applicantParts ? { contactNameParts: applicantParts } : {}),
      },
      { subjectType: 'application', subjectId: application.id },
    );
    if (result.verdict === 'unavailable' && result.provider === 'none' && result.summary === NO_REGISTRY_FOR_CHECK) {
      return review('No registry is configured for this ID type. An admin compares the card with the application.');
    }
    draft.provider = result.provider === 'none' ? null : result.provider;
    draft.registryName = registryNameOf(result);
    const reason = REGISTRY_REASON[result.verdict];
    const summary = reason === 'registry_mismatch' && draft.registryName
      ? `The registry holds "${draft.registryName}", the application says "${application.contactFullName}".`
      : result.summary;
    draft.steps.push({
      step: 'registry',
      verdict: reason === null ? 'passed' : reason === 'provider_unavailable' ? 'unavailable' : 'failed',
      summary,
      provider: draft.provider,
    });
    if (reason) return fail(reason, summary);
    return { ...draft, summary: 'The card, the application and the registry agree.' };
  }
}

const REGISTRY_REASON: Record<KybCheckResult['verdict'], IdCheckReason | null> = {
  match: null,
  mismatch: 'registry_mismatch',
  not_found: 'registry_not_found',
  unavailable: 'provider_unavailable',
};

function readConfident(extraction: DocumentExtraction, field: ExtractionField): string | null {
  const entry = extraction.fields.find((candidate) => candidate.field === field);
  const value = entry?.value?.trim();
  return value && entry && entry.confidence >= OCR_CONFIDENCE_FLOOR ? value : null;
}

/** Surname and first name each read beside their own label; null when the card gave only one name line. */
function readCardNameParts(extraction: DocumentExtraction): PersonNameParts | null {
  const last = readConfident(extraction, 'surname');
  const first = readConfident(extraction, 'first_name');
  if (!last || !first) return null;
  const middle = extraction.fields.find((candidate) => candidate.field === 'middle_name');
  // Confident with no value: the card prints the label empty. Not confident: the card has no such label.
  const known = middle !== undefined && middle.confidence >= OCR_CONFIDENCE_FLOOR;
  return { first, last, middle: known ? middle.value?.trim() || null : undefined };
}

function applicationNameParts(application: StoredOnboardingApplication): PersonNameParts | null {
  if (!application.contactFirstName || !application.contactLastName) return null;
  return { first: application.contactFirstName, middle: application.contactMiddleName ?? null, last: application.contactLastName };
}

/** Only the card's value is quoted back, never a registry's. */
export function namePartMismatchMessage(part: PersonNamePart, card: PersonNameParts, applicant: PersonNameParts): string {
  const label = PERSON_NAME_PART_LABEL[part];
  const onCard = card[part]?.trim();
  const onApplication = applicant[part]?.trim();
  if (!onCard) return `Your ID card shows no ${label}; your application says ${onApplication}.`;
  if (!onApplication) return `The ${label} on your ID card is ${onCard}; your application has none.`;
  return `The ${label} on your ID card is ${onCard}; your application says ${onApplication}.`;
}

function normalizeIdNumber(value: string | null): string | null {
  const number = value?.replace(/[\s\-/]/g, '').toUpperCase() ?? '';
  return /^[A-Z0-9]{6,20}$/.test(number) ? number : null;
}

function registryNameOf(result: KybCheckResult): string | null {
  return result.fields.find((field) => field.name === 'Name on the identification')?.actual ?? null;
}
