import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { KycGate } from '../../../kyc-gate';
import { AppConfigService } from '@shared/config';
import { EncryptedDocumentStore } from '../../../encrypted-document-store';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import { inspectDocumentFile, InvalidDocumentFileError, type UploadedDocumentFile } from '@auth/onboarding/domain/onboarding-document-file';
import { TICKET_FILE_SCANNER, scanRefusal, type TicketFileScanner } from '@auth/support/domain/ports/ticket-file-scanner.port';
import { DevicePartnerRepository } from '../infrastructure/device-partner.repository';
import { DevicePartnerNotFoundError } from '../domain/device-partner';
import { KycDocumentChecks, documentVerdict, withDocumentChecks } from './kyc-document-checks';
import {
  KYC_VERIFIER,
  documentTypesOf,
  missingKycItems,
  requiredKycCount,
  validateKycFields,
  isKycFailed,
  type KycDecider,
  type KycSubject,
  type KycVerdict,
  type KycVerifier,
  type StoredKyc,
} from '../domain/kyc';

const MAX_KYC_BYTES = 5 * 1024 * 1024;
const URL_TTL_SECONDS = 300;
/** Fields a registry or document check reads: changing one after submission sends the KYC back to be checked. */
const CHECKED_FIELDS = [
  'companyName', 'cacNumber', 'tin', 'address', 'contactFirstName', 'contactMiddleName', 'contactLastName', 'contactIdType', 'contactIdNumber',
  'firstName', 'middleName', 'lastName', 'idType', 'idNumber',
];

/** Values held on the account row that count towards KYC (an installer's name and contact details). */
export type KycOverlay = Record<string, unknown>;

@Injectable()
export class KycService {
  private readonly logger = new Logger(KycService.name);

  constructor(
    @Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository,
    @Inject(EncryptedDocumentStore) private readonly storage: EncryptedDocumentStore,
    @Inject(TICKET_FILE_SCANNER) private readonly scanner: TicketFileScanner,
    @Inject(KYC_VERIFIER) private readonly verifier: KycVerifier,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Optional() @Inject(KycGate) private readonly kycGate?: KycGate,
    @Optional() @Inject(KycDocumentChecks) private readonly documentChecks?: KycDocumentChecks,
  ) {}

  record(subject: KycSubject, id: string): Promise<StoredKyc> {
    return this.repo.kyc(subject, id);
  }

  view(record: StoredKyc, overlay: KycOverlay = {}) {
    const fields = { ...record.fields, ...overlay };
    const missing = missingKycItems(record.subjectType, fields, record.documents);
    const required = requiredKycCount(record.subjectType);
    return {
      status: record.status,
      requiredItems: required,
      completedItems: required - missing.length,
      missing,
      fields,
      documents: Object.fromEntries(Object.keys(documentTypesOf(record.subjectType)).map((type) => {
        const doc = record.documents[type];
        return [type, doc ? { fileName: doc.fileName, mimeType: doc.mimeType, size: doc.size, uploadedAt: doc.uploadedAt } : null];
      })),
      submittedAt: record.submittedAt?.toISOString() ?? null,
      verifiedAt: record.verifiedAt?.toISOString() ?? null,
      decisionReason: record.decisionReason,
    };
  }

  /** The admin's view: adds the registry check outcomes and who decided. */
  adminView(record: StoredKyc, overlay: KycOverlay = {}) {
    return {
      ...this.view(record, overlay),
      failed: isKycFailed(record),
      checks: record.checks,
      decidedBy: record.decidedBy,
      decidedAt: record.decidedAt?.toISOString() ?? null,
    };
  }

  /** Saves a draft. After submission every required item must stay filled. */
  async saveFields(subject: KycSubject, id: string, input: Record<string, unknown>, overlay: KycOverlay = {}): Promise<StoredKyc> {
    const record = await this.repo.kyc(subject, id);
    const changes = validateKycFields(subject, input ?? {}, { ...record.fields, ...overlay });
    if (changes.state !== undefined && changes.state !== record.fields.state) {
      // A new state voids the places chosen inside the old one.
      for (const field of ['city', 'lga', 'serviceAreas']) if (changes[field] === undefined) changes[field] = null;
    }
    const fields = { ...record.fields, ...changes };
    const submitted = record.status !== 'not_started' && record.status !== 'in_progress';
    if (submitted) {
      const missing = missingKycItems(subject, { ...fields, ...overlay }, record.documents);
      if (missing.length) throw new OnboardingValidationError(missing[0], `These details are required: ${missing.join(', ')}`);
      await this.assertIdNumberFree(subject, id, fields.idNumber);
    }
    const checkedFieldChanged = CHECKED_FIELDS.some((f) => f in changes && changes[f] !== record.fields[f]);
    // Also while a check runs: its answer would be about the old value.
    const recheck = (record.status === 'verified' || record.status === 'verifying') && checkedFieldChanged;
    const next: StoredKyc = { ...record, fields, status: submitted ? record.status : 'in_progress', updatedAt: new Date() };
    if (!submitted) {
      await this.repo.saveKyc(next);
      return next;
    }
    // Fields only: the listener may have written a verdict since this record was read.
    await this.repo.saveKycFields(subject, id, fields, next.updatedAt);
    return recheck ? this.verify({ ...next, status: 'verifying' }) : this.repo.kyc(subject, id);
  }

  async uploadDocument(subject: KycSubject, id: string, type: string, file?: UploadedDocumentFile): Promise<StoredKyc> {
    if (!(type in documentTypesOf(subject))) throw new DevicePartnerNotFoundError();
    await this.kycGate?.assertAvailable('device_partners');
    // A verified KYC is settled: its documents are the ones that were checked and approved.
    if ((await this.repo.kyc(subject, id)).status === 'verified') {
      throw new OnboardingValidationError(type, 'Documents cannot be changed after verification');
    }
    if (file && file.buffer?.byteLength > MAX_KYC_BYTES) throw new OnboardingValidationError(type, 'File must be 5MB or smaller');
    let inspected;
    try {
      // Any type that accepts PDF, JPG and PNG; KYC documents take all three.
      inspected = inspectDocumentFile('identification_card', file);
    } catch (error) {
      if (error instanceof InvalidDocumentFileError) throw new OnboardingValidationError(type, error.message);
      throw error;
    }
    const refusal = scanRefusal(await this.scanner.scan(inspected.documentName, inspected.mimeType, file!.buffer), this.config.fleet.documentScanRequired);
    if (refusal) throw new OnboardingValidationError(type, `The file was refused: ${refusal}`);

    const record = await this.repo.kyc(subject, id);
    const key = `system/kyc/${subject}s/${id}/${type}-${Date.now()}${inspected.extension}`;
    await this.storage.putObject({ key, body: file!.buffer, contentType: inspected.mimeType, visibility: 'private' });
    const previous = record.documents[type];
    await this.repo.saveKycDocument(subject, id, type, {
      key, fileName: inspected.documentName, mimeType: inspected.mimeType, size: file!.buffer.byteLength, uploadedAt: new Date().toISOString(),
    });
    const next = await this.repo.kyc(subject, id);
    if (previous) await this.storage.deleteObject(previous.key, 'private').catch(() => this.logger.warn(`kyc_document_orphaned:${previous.key}`));
    return next;
  }

  async documentUrl(subject: KycSubject, id: string, type: string): Promise<string> {
    const doc = (await this.repo.kyc(subject, id)).documents[type];
    if (!doc) throw new DevicePartnerNotFoundError();
    return this.storage.createPresignedDownloadUrl({ key: doc.key, expiresIn: URL_TTL_SECONDS, responseContentType: doc.mimeType });
  }

  async submit(subject: KycSubject, id: string, overlay: KycOverlay = {}): Promise<StoredKyc> {
    const record = await this.repo.kyc(subject, id);
    // Resubmitting would throw the approval away for details that were already checked.
    if (record.status === 'verified') throw new OnboardingValidationError('kyc', 'This verification is already approved');
    const missing = missingKycItems(subject, { ...record.fields, ...overlay }, record.documents);
    if (missing.length) throw new OnboardingValidationError(missing[0], `These details are required: ${missing.join(', ')}`);
    await this.assertIdNumberFree(subject, id, record.fields.idNumber);
    return this.verify({ ...record, fields: { ...record.fields, ...overlay }, status: 'verifying', submittedAt: new Date(), updatedAt: new Date() });
  }

  /** Admin decision on a KYC the provider could not settle. */
  async decide(subject: KycSubject, id: string, approve: boolean, reason: string | null, decidedBy: KycDecider): Promise<StoredKyc> {
    const record = await this.repo.kyc(subject, id);
    if (record.status === 'not_started' || record.status === 'in_progress') throw new OnboardingValidationError('kyc', 'This KYC has not been submitted');
    const now = new Date();
    const next: StoredKyc = {
      ...record, status: approve ? 'verified' : 'rejected', verifiedAt: approve ? now : null, decisionReason: reason,
      decidedBy, decidedAt: now, updatedAt: now,
    };
    await this.repo.saveKyc(next);
    return next;
  }

  /** One ID verifies one account of a kind, whatever name it is submitted under. */
  private async assertIdNumberFree(subject: KycSubject, id: string, idNumber: unknown): Promise<void> {
    if (typeof idNumber === 'string' && idNumber && await this.repo.kycIdNumberInUse(subject, id, idNumber)) {
      throw new OnboardingValidationError('idNumber', 'This ID number is already used by another account.');
    }
  }

  private async verify(record: StoredKyc): Promise<StoredKyc> {
    await this.kycGate?.assertAvailable('device_partners');
    const documents = (await this.checksRun()) ? (await this.documentChecks?.check(record)) ?? [] : [];
    // A document that reads differently from the form is refused before any registry is paid for.
    const refusal = documentVerdict(documents);
    if (refusal?.status === 'rejected') {
      const now = new Date();
      const rejected: StoredKyc = {
        ...record, status: 'rejected', decisionReason: refusal.reason, checks: withDocumentChecks(refusal, documents).checks ?? [],
        decidedBy: { kind: 'system' }, decidedAt: now, verifiedAt: null, updatedAt: now,
      };
      await this.repo.saveKyc(rejected);
      return rejected;
    }
    // Saved as waiting before anything is asked, without the last verdict or who decided it; the document outcomes stay for the listener.
    const checks = withDocumentChecks({ status: 'verifying', reason: null }, documents).checks ?? [];
    const waiting: StoredKyc = { ...record, decisionReason: null, verifiedAt: null, checks, decidedBy: null, decidedAt: null };
    await this.repo.saveKyc(waiting);
    const verdict: KycVerdict = await this.verifier.verify(waiting).catch((error: unknown) => {
      // The class only: a message can quote the request.
      this.logger.warn(`kyc_verification_failed:${record.subjectType}:${record.subjectId}:${error instanceof Error ? error.name : 'unknown'}`);
      return { status: 'manual_review' as const, reason: 'The verification provider could not be reached' };
    });
    // The listener writes this verdict; a second save here could undo one it already wrote.
    if (verdict.status === 'verifying') return waiting;
    const final = withDocumentChecks(verdict, checks);
    const now = new Date();
    const settled = final.status === 'verified' || final.status === 'rejected';
    const next: StoredKyc = {
      ...record, status: final.status, decisionReason: final.reason, checks: final.checks ?? [],
      decidedBy: settled ? { kind: 'system' } : null, decidedAt: settled ? now : null,
      verifiedAt: final.status === 'verified' ? now : null, updatedAt: now,
    };
    await this.repo.saveKyc(next);
    return next;
  }

  /** Off in test environments and while the kyc_device_partners flag passes everyone unchecked. */
  private async checksRun(): Promise<boolean> {
    if (!this.config.kyc.devicePartnerChecksEnabled) return false;
    return (await this.kycGate?.mode('device_partners')) !== 'pass';
  }
}
