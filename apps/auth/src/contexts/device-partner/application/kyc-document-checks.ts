import { Inject, Injectable, Logger } from '@nestjs/common';
import { orFallback } from '@shared/errors';
import {
  CONTRADICTION_CONFIDENCE_FLOOR,
  DOCUMENT_EXTRACTOR,
  KYC_IDENTIFICATION_TYPES,
  companyNamesMatch,
  joinPersonName,
  personNamePartMismatch,
  personNamesMatch,
  type DocumentExtraction,
  type DocumentExtractor,
  type ExtractionField,
  type KycDocumentType,
  type PersonNameParts,
} from '@auth/kyc';
import { EncryptedDocumentStore } from '../../../encrypted-document-store';
import { errorClass, type KycCheck, type KycVerdict, type StoredKyc } from '../domain/kyc';

export type DocumentCheckVerdict = 'match' | 'mismatch' | 'unreadable' | 'unavailable' | 'unsupported' | 'unconfirmed';

type Comparison = { detail: string; outcome: 'match' | 'mismatch' | 'unreadable' };
type Reader = (field: ExtractionField) => string | null;

type Expectation = {
  key: string;
  documentType: KycDocumentType;
  label: string;
  compare(read: Reader, extraction: DocumentExtraction): Comparison[];
};

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const alnum = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');
const rcDigits = (value: string) => alnum(value).replace(/^(LLP|RC|BN|IT|LP)/, '');
const digits = (value: string) => value.replace(/\D/g, '');

const ADDRESS_WORDS: Record<string, string> = {
  street: 'st', road: 'rd', avenue: 'ave', close: 'cl', crescent: 'cres', estate: 'est', drive: 'dr', number: 'no',
};
export function normalizeAddress(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((word) => ADDRESS_WORDS[word] ?? word)
    .join(' ');
}

/** The typed street address, word for word, somewhere in the address on the document. */
export function addressAppearsIn(expected: string, actual: string): boolean {
  const want = normalizeAddress(expected);
  return want !== '' && ` ${normalizeAddress(actual)} `.includes(` ${want} `);
}

function compared(detail: string, expected: string, actual: string | null, same: (a: string, b: string) => boolean): Comparison {
  if (!actual) return { detail, outcome: 'unreadable' };
  return { detail, outcome: same(expected, actual) ? 'match' : 'mismatch' };
}

/** Surname, first and middle name each beside their own label; null when the card gave only one name line. */
function cardNameParts(read: Reader, extraction: DocumentExtraction): PersonNameParts | null {
  const last = read('surname');
  const first = read('first_name');
  if (!last || !first) return null;
  const middle = extraction.fields.find((f) => f.field === 'middle_name');
  // Confident with no value: the card prints the label empty. Not confident: the card has no such label.
  const known = middle !== undefined && middle.confidence >= CONTRADICTION_CONFIDENCE_FLOOR;
  return { first, last, middle: known ? middle.value?.trim() || null : undefined };
}

function personComparison(expected: PersonNameParts, read: Reader, extraction: DocumentExtraction): Comparison {
  const card = cardNameParts(read, extraction);
  if (card) return { detail: 'name', outcome: personNamePartMismatch(expected, card) ? 'mismatch' : 'match' };
  return compared('name', joinPersonName(expected), read('full_name'), (a, b) => personNamesMatch(a, b));
}

function idCardExpectation(key: string, label: string, name: PersonNameParts, number: string): Expectation {
  return {
    key, documentType: 'identification_card', label,
    compare: (read, extraction) => [
      personComparison(name, read, extraction),
      compared('ID number', number, read('identification_number'), (a, b) => alnum(a) === alnum(b)),
    ],
  };
}

/** What each uploaded document must agree with on the form. */
export function documentExpectations(record: StoredKyc): Expectation[] {
  const f = record.fields;
  const has = (key: string) => Boolean(record.documents[key]);
  const company = (read: Reader) => compared('company name', text(f.companyName), read('organization_name'), (a, b) => companyNamesMatch(a, b));

  if (record.subjectType === 'installer') {
    return has('id_copy')
      ? [idCardExpectation('id_copy', 'ID copy', { first: text(f.firstName), middle: text(f.middleName) || null, last: text(f.lastName) }, text(f.idNumber))]
      : [];
  }

  const expectations: Expectation[] = [];
  if (has('certificate_of_incorporation')) {
    expectations.push({
      key: 'certificate_of_incorporation', documentType: 'cac_document', label: 'certificate of incorporation',
      compare: (read) => [
        company(read),
        compared('RC number', text(f.cacNumber), read('rc_number'), (a, b) => rcDigits(a) !== '' && rcDigits(a) === rcDigits(b)),
      ],
    });
  }
  if (has('tin_certificate')) {
    expectations.push({
      key: 'tin_certificate', documentType: 'tax_certificate_or_tin', label: 'TIN certificate',
      compare: (read) => [
        company(read),
        compared('TIN', text(f.tin), read('tax_identification_number'), (a, b) => digits(a) !== '' && digits(a) === digits(b)),
      ],
    });
  }
  if (has('contact_id')) {
    expectations.push(idCardExpectation(
      'contact_id', "contact person's ID",
      { first: text(f.contactFirstName), middle: text(f.contactMiddleName) || null, last: text(f.contactLastName) },
      text(f.contactIdNumber),
    ));
  }
  if (has('proof_of_address')) {
    expectations.push({
      key: 'proof_of_address', documentType: 'utility_bill', label: 'proof of business address',
      compare: (read) => [company(read), compared('address', text(f.address), read('address'), addressAppearsIn)],
    });
  }
  return expectations;
}

export type DocumentCheck = KycCheck & { verdict: DocumentCheckVerdict; details?: string[] };

/** One document's outcome: any detail that reads differently is a mismatch; one that cannot be read is unreadable. */
export function judgeDocument(expectation: Expectation, extraction: DocumentExtraction | null): DocumentCheck {
  const base = { check: `document:${expectation.key}`, label: expectation.label };
  if (!extraction || extraction.outcome === 'unavailable') return { ...base, verdict: 'unavailable' };
  if (extraction.outcome === 'rejected') return { ...base, verdict: 'unreadable' };
  const read: Reader = (field) => {
    const entry = extraction.fields.find((candidate) => candidate.field === field);
    const value = entry?.value?.trim();
    return value && entry && entry.confidence >= CONTRADICTION_CONFIDENCE_FLOOR ? value : null;
  };
  const results = expectation.compare(read, extraction);
  const mismatched = results.filter((r) => r.outcome === 'mismatch').map((r) => r.detail);
  if (mismatched.length) return { ...base, verdict: 'mismatch', details: mismatched };
  const unreadable = results.filter((r) => r.outcome === 'unreadable').map((r) => r.detail);
  if (unreadable.length) return { ...base, verdict: 'unreadable', details: unreadable };
  return { ...base, verdict: 'match' };
}

/** A partner's contact ID of a type no registry checks is a person's call. */
function contactIdCoverage(record: StoredKyc): DocumentCheck[] {
  if (record.subjectType !== 'partner') return [];
  const type = text(record.fields.contactIdType);
  const checkable = type === 'international_passport' || (KYC_IDENTIFICATION_TYPES as readonly string[]).includes(type);
  return checkable ? [] : [{ check: 'contact_id_registry', label: "contact person's ID", verdict: 'unsupported' }];
}

/** A liveness check only a person can settle; kept beside the documents, it holds an approval for an admin. */
export const LIVENESS_UNCONFIRMED: DocumentCheck = { check: 'liveness', label: 'liveness check', verdict: 'unconfirmed' };

const list = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/**
 * What the documents alone decide: a clear mismatch rejects, anything the automation could not
 * read or cover goes to a person, and all matching leaves it to the registries.
 */
export function documentVerdict(checks: readonly DocumentCheck[]): KycVerdict | null {
  const mismatches = checks.filter((c) => c.verdict === 'mismatch');
  if (mismatches.length) {
    return {
      status: 'rejected',
      reason: mismatches.map((c) => `${capitalize(`the ${c.label}`)} does not match the ${list(c.details ?? [])} you entered.`).join(' '),
    };
  }
  const unclear = checks.filter((c) => c.verdict !== 'match');
  if (!unclear.length) return null;
  const parts = [
    ...unclear.filter((c) => c.verdict === 'unreadable').map((c) => `the ${c.label} could not be read clearly`),
    ...(unclear.some((c) => c.verdict === 'unavailable') ? ['the documents could not be read automatically'] : []),
    ...unclear.filter((c) => c.verdict === 'unconfirmed').map((c) => `the ${c.label} could not be confirmed automatically`),
    ...unclear.filter((c) => c.verdict === 'unsupported').map(() => "this ID type cannot be checked automatically"),
  ];
  return { status: 'manual_review', reason: `${capitalize(list([...new Set(parts)]))}, so an admin will check it.` };
}

/** The registries' verdict with the documents': a refusal stands, and an approval waits for a person when a document did not settle. */
export function withDocumentChecks(verdict: KycVerdict, documents: readonly KycCheck[]): KycVerdict {
  const fromDocuments = documentVerdict(documents as DocumentCheck[]);
  const checks = [...documents.map(({ check, label, verdict: v }) => ({ check, label, verdict: v })), ...(verdict.checks ?? [])];
  if (verdict.status === 'rejected' || !fromDocuments) return { ...verdict, checks };
  if (fromDocuments.status === 'rejected') return { ...fromDocuments, checks };
  if (verdict.status === 'verified') return { ...fromDocuments, checks };
  return { ...verdict, checks };
}

/** Reads every uploaded document and compares it with the form. Never throws: an outage is `unavailable`. */
@Injectable()
export class KycDocumentChecks {
  private readonly logger = new Logger(KycDocumentChecks.name);

  constructor(
    @Inject(DOCUMENT_EXTRACTOR) private readonly extractor: DocumentExtractor,
    @Inject(EncryptedDocumentStore) private readonly storage: EncryptedDocumentStore,
  ) {}

  async check(record: StoredKyc): Promise<DocumentCheck[]> {
    const documents = await Promise.all(documentExpectations(record).map(async (expectation) => {
      const doc = record.documents[expectation.key];
      const extraction = await orFallback(
        async () =>
          this.extractor.extract({
            documentId: `${record.subjectType}:${record.subjectId}:${expectation.key}`,
            documentType: expectation.documentType,
            mimeType: doc.mimeType,
            bytes: await this.storage.getObject(doc.key, 'private'),
          }),
        null,
        (error) => this.logger.warn(`kyc_document_check_failed:${record.subjectType}:${record.subjectId}:${expectation.key}:${errorClass(error)}`),
      );
      return judgeDocument(expectation, extraction);
    }));
    return [...documents, ...contactIdCoverage(record)];
  }
}
