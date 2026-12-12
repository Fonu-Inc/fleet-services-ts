import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import {
  DOCUMENT_EXTRACTOR,
  KYB_VERIFICATION,
  KYC_IDENTIFICATION_TYPES,
  NO_REGISTRY_FOR_CHECK,
  maskIdentifier,
  personNamesMatch,
  type DocumentExtraction,
  type DocumentExtractor,
  type ExtractionField,
  type KybCheckResult,
  type KybVerification,
} from '@auth/kyc';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import type {
  StoredOnboardingApplication,
  StoredOnboardingApplicationDocument,
} from '@auth/onboarding/domain/onboarding-application.repository';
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

    const cardName = readConfident(extraction, 'full_name');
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

    if (!personNamesMatch(application.contactFullName, cardName)) {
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

function normalizeIdNumber(value: string | null): string | null {
  const number = value?.replace(/[\s\-/]/g, '').toUpperCase() ?? '';
  return /^[A-Z0-9]{6,20}$/.test(number) ? number : null;
}

function registryNameOf(result: KybCheckResult): string | null {
  return result.fields.find((field) => field.name === 'Name on the identification')?.actual ?? null;
}
