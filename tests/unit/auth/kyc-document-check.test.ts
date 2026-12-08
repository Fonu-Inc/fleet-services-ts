import { describe, expect, it } from 'vitest';
import {
  findDocumentContradictions,
  readExtractedField,
} from '@auth/kyc/domain/document-check';
import type { DocumentExtraction } from '@auth/kyc/domain/document-extraction';

function extraction(
  fields: DocumentExtraction['fields'],
): DocumentExtraction {
  return {
    documentId: 'document-1',
    documentType: 'cac_document',
    outcome: 'extracted',
    fields,
    engine: 'doc-extractor',
    engineVersion: '1',
    extractedAt: new Date('2026-12-08T10:00:00Z'),
  };
}

const claims = [
  { field: 'rc_number' as const, claimed: 'RC-1234567' },
  { field: 'tax_identification_number' as const, claimed: null },
];

describe('document reading', () => {
  it('never uses a field the scanner was unsure about', () => {
    const read = extraction([
      { field: 'identification_number', value: '12345678901', confidence: 0 },
    ]);

    expect(readExtractedField(read, 'identification_number')).toBeNull();
  });

  it('reads a field it was sure about', () => {
    const read = extraction([
      { field: 'identification_number', value: '12345678901', confidence: 0.4 },
    ]);

    expect(readExtractedField(read, 'identification_number')).toBe(
      '12345678901',
    );
  });

  it('ignores a contradiction the scanner was unsure about', () => {
    const read = extraction([
      { field: 'rc_number', value: 'RC-7654321', confidence: 0.59 },
    ]);

    expect(findDocumentContradictions(claims, [read])).toEqual([]);
  });

  it('reports the same number written differently as no contradiction', () => {
    const read = extraction([
      { field: 'rc_number', value: 'rc 1234567', confidence: 0.9 },
    ]);

    expect(findDocumentContradictions(claims, [read])).toEqual([]);
  });

  it('reports a plainly different number with both values for the reviewer', () => {
    const read = extraction([
      { field: 'rc_number', value: 'RC-7654321', confidence: 0.6 },
    ]);

    expect(findDocumentContradictions(claims, [read])).toEqual([
      'rc_number reads RC-7654321 on the document, not RC-1234567',
    ]);
  });

  it('skips a field the form did not claim', () => {
    const read = extraction([
      { field: 'tax_identification_number', value: 'TIN-1', confidence: 0.99 },
    ]);

    expect(findDocumentContradictions(claims, [read])).toEqual([]);
  });
});
