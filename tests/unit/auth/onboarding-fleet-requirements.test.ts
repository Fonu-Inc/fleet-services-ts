import { describe, expect, it } from "vitest";
import {
  acceptedDocumentTypes,
  DRAFT_LIFETIME_MS,
  isDraftExpired,
  missingDocumentTypes,
  requestedDeviceCount,
  vehiclesMissingDocuments,
} from "@auth/onboarding/domain/onboarding-application.support";
import type {
  StoredOnboardingApplication,
  StoredOnboardingApplicationDocument,
  StoredOnboardingApplicationVehicle,
  StoredOnboardingDeviceRequest,
} from "@auth/onboarding/domain/onboarding-application.repository";
import {
  buildOnboardingVehicleCsvTemplate,
  parseOnboardingVehicleCsv,
  VehicleCsvColumnsMissingError,
} from "@auth/onboarding/domain/onboarding-vehicle-csv";

function vehicle(
  id: string,
  registrationNumber: string,
): StoredOnboardingApplicationVehicle {
  return {
    id,
    applicationId: "app-1",
    registrationNumber,
    vehicleType: "truck",
    make: "Toyota",
    model: "Hilux",
    year: null,
    engineNumber: null,
    chassisNumber: null,
    color: null,
    engineCapacity: null,
    odometerReading: null,
    purchaseType: null,
    purchaseTypeOther: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function deviceRequest(quantity: number): StoredOnboardingDeviceRequest {
  return {
    id: `req-${quantity}`,
    applicationId: "app-1",
    quantity,
    useCase: "Tracking the distribution fleet",
    notes: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe("Required documents by applicant type", () => {
  it("asks an enterprise applicant for the six business documents", () => {
    expect(missingDocumentTypes("enterprise", [])).toEqual([
      "customer_request_letter",
      "cac_document",
      "tax_certificate_or_tin",
      "signature_card",
      "utility_bill",
      "identification_card",
    ]);
  });

  it("asks an owner operator for the request letter and an ID", () => {
    expect(missingDocumentTypes("owner_operator", [])).toEqual([
      "customer_request_letter",
      "identification_card",
    ]);
  });

  it("asks a returning customer of either type for the request letter only", () => {
    for (const applicantType of ["enterprise", "owner_operator"] as const) {
      expect(missingDocumentTypes(applicantType, [], true)).toEqual(["customer_request_letter"]);
    }
  });

  it("accepts each vehicle's three papers without asking for them at application level", () => {
    for (const applicantType of ["enterprise", "owner_operator"] as const) {
      expect(acceptedDocumentTypes(applicantType)).toEqual(
        expect.arrayContaining(["proof_of_ownership", "vehicle_license", "roadworthiness_certificate"]),
      );
      expect(missingDocumentTypes(applicantType, [])).not.toContain("proof_of_ownership");
    }
  });

  it("does not ask either type for the signed indemnity form", () => {
    for (const applicantType of ["enterprise", "owner_operator"] as const) {
      expect(missingDocumentTypes(applicantType, [])).not.toContain(
        "signed_indemnity_form",
      );
    }
  });
});

describe("Per-vehicle documents", () => {
  it("ask every vehicle of either type for its licence, proof of ownership and roadworthiness certificate", () => {
    const vehicles = [vehicle("v1", "LAG-123-ABC"), vehicle("v2", "LAG-456-DEF")];
    const licence = { vehicleId: "v1", documentType: "vehicle_license" } as StoredOnboardingApplicationDocument;

    for (const applicantType of ["enterprise", "owner_operator"] as const) {
      const missing = vehiclesMissingDocuments(applicantType, vehicles, [licence]);
      expect(missing.filter((entry) => entry.vehicleId === "v1").map((entry) => entry.documentType)).toEqual([
        "proof_of_ownership",
        "roadworthiness_certificate",
      ]);
      expect(missing.filter((entry) => entry.vehicleId === "v2")).toHaveLength(3);
    }
  });

  it("are not asked of a returning customer", () => {
    expect(vehiclesMissingDocuments("enterprise", [vehicle("v1", "LAG-123-ABC")], [], true)).toEqual([]);
  });
});

describe("Requested device count", () => {
  it("totals every request on the application", () => {
    expect(requestedDeviceCount([deviceRequest(2), deviceRequest(3)])).toBe(5);
  });

  it("is zero when nothing was requested", () => {
    expect(requestedDeviceCount([])).toBe(0);
  });
});

describe("Vehicle CSV", () => {
  it("parses the template it hands out", () => {
    const parsed = parseOnboardingVehicleCsv(
      buildOnboardingVehicleCsvTemplate(),
    );

    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0].registrationNumber).toBe("LAG-123-ABC");
    expect(parsed.rows[0].vehicleType).toBe("truck");
  });

  it("keeps the good rows and reports the broken ones", () => {
    const parsed = parseOnboardingVehicleCsv(
      [
        "registration_number,vehicle_type,make,model",
        "LAG-111-AAA,truck,Toyota,Hilux",
        "LAG-222-BBB,submarine,Toyota,Hilux",
      ].join("\n"),
    );

    expect(parsed.rows).toHaveLength(1);
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0].line).toBe(3);
  });

  it("refuses a file missing a required column", () => {
    expect(() =>
      parseOnboardingVehicleCsv("registration_number,make\nLAG-111-AAA,Toyota"),
    ).toThrow(VehicleCsvColumnsMissingError);
  });
});

function application(
  status: StoredOnboardingApplication["status"],
  updatedAt: Date,
): StoredOnboardingApplication {
  return {
    id: "app-1",
    reference: "APP-2026-ABCD",
    tokenHash: "hash",
    applicantType: "enterprise",
    organizationName: "Arne logistics Ltd",
    businessEmail: "jane@arne.com",
    organizationPhone: "+2348000000000",
    contactFullName: "Jane Doe",
    contactRole: null,
    streetAddress: "Mazi Fedelis Street",
    city: "Abuja",
    state: "FCT",
    rcNumber: null,
    taxIdentificationNumber: null,
    identificationType: null,
    identificationNumber: null,
    m2mPlanCode: null,
    billingCycle: "annual",
    billingEmail: null,
    billingEmailVerifiedAt: null,
    emailVerifiedAt: null,
    phoneVerifiedAt: null,
    status,
    stage: "application",
    submittedAt: null,
    reviewedBy: null,
    reviewedAt: null,
    decisionReason: null,
    tenantId: null,
    setupLinkStatus: null,
    setupLinkSentAt: null,
    setupLinkError: null,
    setupLinkAttempts: 0,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt,
  };
}

describe("Draft lifetime", () => {
  const now = new Date("2026-09-22T12:00:00Z");

  it("expires a draft left untouched past the lifetime", () => {
    const stale = new Date(now.getTime() - DRAFT_LIFETIME_MS - 1000);
    expect(isDraftExpired(application("draft", stale), now)).toBe(true);
  });

  it("keeps a draft alive while it is being worked on", () => {
    const recent = new Date(now.getTime() - DRAFT_LIFETIME_MS + 1000);
    expect(isDraftExpired(application("draft", recent), now)).toBe(false);
  });

  it("never expires an application that has left the applicant's hands", () => {
    const stale = new Date(now.getTime() - DRAFT_LIFETIME_MS * 4);
    for (const status of ["submitted", "under_review", "approved"] as const) {
      expect(isDraftExpired(application(status, stale), now)).toBe(false);
    }
  });
});
