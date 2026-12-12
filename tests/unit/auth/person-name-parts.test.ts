import { describe, expect, it } from "vitest";
import { joinPersonName, personNamePartMismatch, personNamePartsMatch } from "@auth/kyc";
import { comparePersonNameByRole } from "@auth/kyc/infrastructure/kyb/kyb-http";
import { validateApplicationDetails } from "@auth/onboarding/application/use-cases/create-onboarding-application.use-case";
import { OnboardingValidationError } from "@auth/onboarding/domain/onboarding-application.validation";

const victor = { first: "Victor", middle: "Chukwunweike", last: "Akaaha" };

describe("personNamePartsMatch", () => {
  it("passes the same parts in the same roles", () => {
    expect(personNamePartsMatch(victor, { first: "Victor", middle: "Chukwunweike", last: "Akaaha" })).toBe(true);
  });

  it("ignores case and accents in each part", () => {
    expect(personNamePartsMatch(victor, { first: "VICTOR", middle: "chukwúnweike", last: "AKAAHA" })).toBe(true);
  });

  it("refuses a middle name entered as the first name", () => {
    expect(personNamePartMismatch(victor, { first: "Chukwunweike", middle: "Victor", last: "Akaaha" })).toBe("first");
  });

  it("refuses a surname that sits in the middle", () => {
    expect(personNamePartMismatch(victor, { first: "Victor", middle: "Akaaha", last: "Chukwunweike" })).toBe("last");
  });

  it("refuses a middle name on one side only", () => {
    expect(personNamePartMismatch(victor, { first: "Victor", middle: null, last: "Akaaha" })).toBe("middle");
    expect(personNamePartMismatch({ ...victor, middle: null }, victor)).toBe("middle");
  });

  it("passes when neither side has a middle name", () => {
    expect(personNamePartsMatch({ ...victor, middle: null }, { ...victor, middle: "" })).toBe(true);
  });

  it("skips the middle name when one side doesn't know it", () => {
    expect(personNamePartsMatch(victor, { first: "Victor", last: "Akaaha" })).toBe(true);
  });

  it("compares a part of several words word for word, in order", () => {
    const expected = { first: "Mary Jane", middle: null, last: "Ade Bayo" };
    expect(personNamePartsMatch(expected, { first: "mary jane", middle: null, last: "Ade-Bayo" })).toBe(true);
    expect(personNamePartsMatch(expected, { first: "Jane Mary", middle: null, last: "Ade Bayo" })).toBe(false);
  });

  it("joins the parts first, middle, last", () => {
    expect(joinPersonName(victor)).toBe("Victor Chukwunweike Akaaha");
    expect(joinPersonName({ ...victor, middle: null })).toBe("Victor Akaaha");
  });
});

describe("comparePersonNameByRole", () => {
  it("compares a registry answer by role when the applicant's parts are known", () => {
    const swapped = comparePersonNameByRole(
      "Name on the identification",
      { fullName: "Victor Chukwunweike Akaaha", parts: victor },
      { first: "Chukwunweike", middle: "Victor", last: "Akaaha" },
    );
    expect(swapped.matched).toBe(false);
    expect(comparePersonNameByRole(
      "Name on the identification",
      { fullName: "Victor Chukwunweike Akaaha", parts: victor },
      { first: "VICTOR", middle: "CHUKWUNWEIKE", last: "AKAAHA" },
    ).matched).toBe(true);
  });

  it("falls back to the ordered full name without the applicant's parts", () => {
    expect(comparePersonNameByRole(
      "Name on the identification",
      { fullName: "Victor Chukwunweike Akaaha" },
      { first: "Victor", middle: "Chukwunweike", last: "Akaaha" },
    ).matched).toBe(true);
  });
});

describe("owner-operator name on the application", () => {
  const base = {
    applicantType: "owner_operator",
    organizationName: "Anything Typed",
    businessEmail: "victor@example.com",
    organizationPhone: "+2348031234567",
    contactFullName: "ignored",
    streetAddress: "12 Allen Avenue",
    city: "Ikeja",
    state: "Lagos",
  };

  it("stores the parts, rebuilds the full name and names the organization after the applicant", () => {
    const details = validateApplicationDetails({
      ...base,
      contactFirstName: " Victor ",
      contactMiddleName: "Chukwunweike",
      contactLastName: "Akaaha",
    });
    expect(details).toMatchObject({
      contactFirstName: "Victor",
      contactMiddleName: "Chukwunweike",
      contactLastName: "Akaaha",
      contactFullName: "Victor Chukwunweike Akaaha",
      organizationName: "Victor Chukwunweike Akaaha",
    });
  });

  it("keeps a blank middle name as none", () => {
    const details = validateApplicationDetails({ ...base, contactFirstName: "Victor", contactMiddleName: "  ", contactLastName: "Akaaha" });
    expect(details.contactMiddleName).toBeNull();
    expect(details.contactFullName).toBe("Victor Akaaha");
  });

  it("refuses a part with digits", () => {
    expect(() => validateApplicationDetails({ ...base, contactFirstName: "Vict0r", contactLastName: "Akaaha" })).toThrow(OnboardingValidationError);
  });

  it("keeps the single full name for an enterprise", () => {
    const details = validateApplicationDetails({
      ...base,
      applicantType: "enterprise",
      organizationName: "Acme Logistics Ltd",
      contactFullName: "Adaeze Okonkwo",
      contactFirstName: "Ignored",
      contactLastName: "Ignored",
    });
    expect(details).toMatchObject({ organizationName: "Acme Logistics Ltd", contactFullName: "Adaeze Okonkwo", contactFirstName: null });
  });
});

describe("application location", () => {
  it("keeps a typed town as the city and checks the LGA against the state", async () => {
    const { validateLocation } = await import("@auth/onboarding/domain/onboarding-application.validation");
    expect(validateLocation({ streetAddress: "12 Allen Avenue", lga: "Amuwo-Odofin", city: "Festac Town", state: "Lagos" }))
      .toMatchObject({ lga: "Amuwo-Odofin", city: "Festac Town", state: "Lagos" });
    expect(validateLocation({ streetAddress: "12 Allen Avenue", city: "Satellite Town", state: "Lagos" }).lga).toBeNull();
    expect(() => validateLocation({ streetAddress: "12 Allen Avenue", lga: "Garki", city: "Festac Town", state: "Lagos" })).toThrow();
  });
});
