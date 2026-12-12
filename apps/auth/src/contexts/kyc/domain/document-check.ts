import type { DocumentExtraction, ExtractionField } from './document-extraction';
import { maskIdentifier } from './masking';

/** Below this an extraction is a guess, and a guess must not stop an approval. */
export const CONTRADICTION_CONFIDENCE_FLOOR = 0.6;

export type KycDocumentClaim = {
  field: ExtractionField;
  claimed: string | null;
};

/** A field the two scanner passes disagreed on scores 0 and is never used. */
export function readExtractedField(
  extraction: DocumentExtraction,
  field: ExtractionField,
): string | null {
  const entry = extraction.fields.find((candidate) => candidate.field === field);
  if (!entry?.value || entry.confidence <= 0) return null;
  return entry.value;
}

/**
 * Where a document plainly says something other than the form did.
 *
 * Only identifiers, and only exactly: names on Nigerian paperwork vary in ways
 * OCR cannot judge, so comparing them would invent contradictions.
 */
export function findDocumentContradictions(
  claims: readonly KycDocumentClaim[],
  extractions: readonly DocumentExtraction[],
): string[] {
  const contradictions: string[] = [];

  for (const extraction of extractions) {
    for (const { field, claimed } of claims) {
      if (!claimed) continue;

      const read = extraction.fields.find((entry) => entry.field === field);
      if (
        !read?.value ||
        read.confidence < CONTRADICTION_CONFIDENCE_FLOOR ||
        normalize(read.value) === normalize(claimed)
      ) {
        continue;
      }

      // Masked here, once: the row, the GET response and any log built from it
      // must never hold the full numbers.
      contradictions.push(
        `${field} reads ${maskIdentifier(read.value)} on the document, not ${maskIdentifier(claimed)}`,
      );
    }
  }

  return contradictions;
}

function normalize(value: string): string {
  return value.replace(/[\s\-/]/g, '').toUpperCase();
}
