import { describe, expect, it } from "vitest";
import type { DocumentExtraction, ExtractionField } from "@auth/kyc";
import type { StoredKyc } from "@auth/device-partner/domain/kyc";
import { missingKycItems, validateKycFields } from "@auth/device-partner/domain/kyc";
import {
  addressAppearsIn,
  documentExpectations,
  documentVerdict,
  judgeDocument,
  withDocumentChecks,
} from "@auth/device-partner/application/kyc-document-checks";

const NOW = new Date("2026-12-13T10:00:00Z");
const DOC = { key: "k", fileName: "f.pdf", mimeType: "application/pdf", size: 1, uploadedAt: NOW.toISOString() };

const PARTNER = {
  companyName: "Arne Logistics Ltd", cacNumber: "RC123456", tin: "12345678", address: "12 Adeola Odeku Street",
  contactFirstName: "Jane", contactMiddleName: "Ada", contactLastName: "Doe", contactIdType: "nin", contactIdNumber: "12345678901",
};

function partner(documents: string[], fields: Record<string, unknown> = PARTNER): StoredKyc {
  return {
    subjectType: "partner", subjectId: "p-1", status: "verifying", fields,
    documents: Object.fromEntries(documents.map((d) => [d, DOC])),
    submittedAt: NOW, verifiedAt: null, decisionReason: null, checks: [], decidedBy: null, decidedAt: null, updatedAt: NOW,
  };
}

function read(fields: Partial<Record<ExtractionField, string | null>>, confidence = 0.95): DocumentExtraction {
  return {
    documentId: "d", documentType: "cac_document", outcome: "extracted", engine: "test", engineVersion: "1", extractedAt: NOW,
    fields: Object.entries(fields).map(([field, value]) => ({ field: field as ExtractionField, value: value ?? null, confidence })),
  };
}

const expectation = (record: StoredKyc, key: string) => {
  const found = documentExpectations(record).find((e) => e.key === key);
  if (!found) throw new Error(`no expectation for ${key}`);
  return found;
};

describe("partner document checks", () => {
  it("passes a CAC certificate whose name and RC number agree, Ltd against LIMITED", () => {
    const check = judgeDocument(
      expectation(partner(["certificate_of_incorporation"]), "certificate_of_incorporation"),
      read({ organization_name: "ARNE LOGISTICS LIMITED", rc_number: "RC: 123456" }),
    );
    expect(check.verdict).toBe("match");
  });

  it("names every detail a CAC certificate contradicts", () => {
    const check = judgeDocument(
      expectation(partner(["certificate_of_incorporation"]), "certificate_of_incorporation"),
      read({ organization_name: "Other Company Ltd", rc_number: "RC 999999" }),
    );
    expect(check).toMatchObject({ verdict: "mismatch", details: ["company name", "RC number"] });
  });

  it("treats a detail read below the confidence floor as unreadable, not as a mismatch", () => {
    const check = judgeDocument(
      expectation(partner(["certificate_of_incorporation"]), "certificate_of_incorporation"),
      read({ organization_name: "Other Company Ltd", rc_number: "RC 999999" }, 0.4),
    );
    expect(check.verdict).toBe("unreadable");
  });

  it("checks a TIN certificate only when one was uploaded", () => {
    expect(documentExpectations(partner(["certificate_of_incorporation"])).map((e) => e.key)).not.toContain("tin_certificate");
    const check = judgeDocument(
      expectation(partner(["tin_certificate"]), "tin_certificate"),
      read({ organization_name: "Arne Logistics Limited", tax_identification_number: "1234-5679" }),
    );
    expect(check).toMatchObject({ verdict: "mismatch", details: ["TIN"] });
  });

  it("matches the contact's ID card name part by part", () => {
    const contactId = expectation(partner(["contact_id"]), "contact_id");
    expect(judgeDocument(contactId, read({ surname: "DOE", first_name: "JANE", middle_name: "ADA", identification_number: "12345678901" })).verdict)
      .toBe("match");
    // The middle name standing in as the first name is a different name.
    expect(judgeDocument(contactId, read({ surname: "DOE", first_name: "ADA", middle_name: "JANE", identification_number: "12345678901" })))
      .toMatchObject({ verdict: "mismatch", details: ["name"] });
  });

  it("refuses a contact ID card carrying another number", () => {
    const check = judgeDocument(
      expectation(partner(["contact_id"]), "contact_id"),
      read({ full_name: "Jane Ada Doe", identification_number: "99999999999" }),
    );
    expect(check).toMatchObject({ verdict: "mismatch", details: ["ID number"] });
  });

  it("needs the company name and the typed address on the proof of address", () => {
    const proof = expectation(partner(["proof_of_address"]), "proof_of_address");
    expect(judgeDocument(proof, read({ organization_name: "Arne Logistics Ltd", address: "12, Adeola Odeku St., Victoria Island, Lagos" })).verdict)
      .toBe("match");
    expect(judgeDocument(proof, read({ organization_name: "Arne Logistics Ltd", address: "4 Allen Avenue, Ikeja" })))
      .toMatchObject({ verdict: "mismatch", details: ["address"] });
  });

  it("calls a refused file unreadable and a reader outage unavailable", () => {
    const cac = expectation(partner(["certificate_of_incorporation"]), "certificate_of_incorporation");
    expect(judgeDocument(cac, { ...read({}), outcome: "rejected" }).verdict).toBe("unreadable");
    expect(judgeDocument(cac, null).verdict).toBe("unavailable");
  });
});

describe("address matching", () => {
  it("finds the typed street words in order, with the usual abbreviations", () => {
    expect(addressAppearsIn("12 Adeola Odeku Street", "12 ADEOLA ODEKU ST VICTORIA ISLAND")).toBe(true);
    expect(addressAppearsIn("12 Adeola Odeku Street", "112 ADEOLA ODEKU ST")).toBe(false);
    expect(addressAppearsIn("", "anything")).toBe(false);
  });
});

describe("document verdict", () => {
  it("rejects on any mismatch and says which document and detail", () => {
    expect(documentVerdict([
      { check: "document:certificate_of_incorporation", label: "certificate of incorporation", verdict: "mismatch", details: ["company name", "RC number"] },
      { check: "document:contact_id", label: "contact person's ID", verdict: "match" },
    ])).toEqual({
      status: "rejected",
      reason: "The certificate of incorporation does not match the company name and RC number you entered.",
    });
  });

  it("sends anything unread or uncovered to a person, and leaves all-matching alone", () => {
    expect(documentVerdict([{ check: "contact_id_registry", label: "contact person's ID", verdict: "unsupported" }]))
      .toEqual({ status: "manual_review", reason: "This ID type cannot be checked automatically, so an admin will check it." });
    expect(documentVerdict([{ check: "document:contact_id", label: "contact person's ID", verdict: "match" }])).toBeNull();
  });

  it("never lets a document soften a registry refusal", () => {
    const merged = withDocumentChecks(
      { status: "rejected", reason: "The CAC registration details do not match the registry.", checks: [] },
      [{ check: "document:proof_of_address", label: "proof of business address", verdict: "unavailable" }],
    );
    expect(merged.status).toBe("rejected");
  });
});

describe("partner KYC fields", () => {
  it("keeps the whole contact name in step with its parts", () => {
    expect(validateKycFields("partner", { contactFirstName: "Joan" }, PARTNER).contactName).toBe("Joan Ada Doe");
  });

  it("requires the contact's ID and, with a TIN certificate, the TIN", () => {
    const missing = missingKycItems("partner", { ...PARTNER, contactIdType: null, tin: null }, { tin_certificate: DOC });
    expect(missing).toEqual(expect.arrayContaining(["contactIdType", "tin"]));
  });
});
