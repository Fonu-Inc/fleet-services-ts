export const EXTRACTION_FIELDS = [
  'organization_name',
  'rc_number',
  'tax_identification_number',
  'identification_number',
  'address',
  'issued_on',
  /** "First Middle Last" as printed on an identification card. */
  'full_name',
  /** ID cards: each read only beside its own label. A middle_name of null at full confidence means the card prints none. */
  'surname',
  'first_name',
  'middle_name',
  /** Read off a vehicle licence, proof of ownership or roadworthiness certificate only. */
  'registration_number',
  'vehicle_make',
  'vehicle_model',
  'owner_name',
  'chassis_number',
  'engine_number',
  'vehicle_color',
  /** YYYY-MM-DD. */
  'expiry_date',
] as const;
export type ExtractionField = (typeof EXTRACTION_FIELDS)[number];

/** The catalog lives here; onboarding re-exports this so the two cannot drift. */
export const KYC_DOCUMENT_TYPES = [
  'customer_request_letter',
  'cac_document',
  'tax_certificate_or_tin',
  'signature_card',
  'utility_bill',
  'identification_card',
  'proof_of_ownership',
  'vehicle_license',
  'roadworthiness_certificate',
  'signed_indemnity_form',
] as const;
export type KycDocumentType = (typeof KYC_DOCUMENT_TYPES)[number];

export type ExtractedField = {
  field: ExtractionField;
  value: string | null;
  /** 0 to 1; a field the two passes disagreed on scores 0. */
  confidence: number;
};

/** `rejected` is about the document; `unavailable` is about the service and may pass. */
export const DOCUMENT_EXTRACTION_OUTCOMES = [
  'extracted',
  'unavailable',
  'rejected',
] as const;
export type DocumentExtractionOutcome =
  (typeof DOCUMENT_EXTRACTION_OUTCOMES)[number];

export type DocumentExtraction = {
  documentId: string;
  documentType: KycDocumentType;
  outcome: DocumentExtractionOutcome;
  fields: ExtractedField[];
  /** Named and versioned so a re-run years later can be compared to this one. */
  engine: string;
  engineVersion: string;
  extractedAt: Date;
};

export type DocumentToExtract = {
  documentId: string;
  documentType: KycDocumentType;
  mimeType: string;
  bytes: Buffer;
};

/** Never authoritative alone: it can support or contradict a registry answer, and never alters the stored file. */
export interface DocumentExtractor {
  extract(document: DocumentToExtract): Promise<DocumentExtraction>;
}

export const DOCUMENT_EXTRACTOR = Symbol('DOCUMENT_EXTRACTOR');
