import {
  NO_REGISTRY_FOR_CHECK,
  normalizePlate,
  vehicleWordsMatch,
  type DocumentExtraction,
  type DocumentExtractor,
  type ExtractionField,
  type KybCheckResult,
  type KybVerification,
  type KycCallContext,
} from '@auth/kyc';
import type { OnboardingApplicantType, VehicleDocumentType } from '@auth/onboarding/domain/onboarding-application.repository';
import {
  VEHICLE_DOCUMENT_NAME,
  asksRegistry,
  checksExpiry,
  comparesOwner,
  vehicleOwnerMatches,
  type StoredVehicleCheck,
  type VehicleCheckReason,
  type VehicleCheckStep,
  type VehicleDetailField,
} from '@auth/onboarding/domain/onboarding-vehicle-check';
import { OCR_CONFIDENCE_FLOOR } from './owner-operator-id-check.service';

export type VehiclePaperDraft = Pick<
  StoredVehicleCheck,
  | 'outcome' | 'reason' | 'summary' | 'steps' | 'mismatchedFields' | 'mismatches' | 'licencePlate' | 'licenceMake'
  | 'licenceModel' | 'licenceOwner' | 'licenceExpiry' | 'registryOwner' | 'provider'
>;

/** Whose vehicle the paper is checked against: an onboarding application's, or one a tenant added in the app. */
export type VehiclePaperSubject = {
  applicantType: OnboardingApplicantType;
  expectedOwner: string;
  vehicle: {
    registrationNumber: string;
    make: string;
    model: string;
    chassisNumber: string | null;
    engineNumber: string | null;
    color: string | null;
  };
  registrySubject: KycCallContext;
};

/**
 * Reads one vehicle paper and compares it with the typed vehicle: the plate always, the owner on an owner operator's
 * proof of ownership, the expiry on the licence and the roadworthiness certificate, and the plate registry on the proof
 * of ownership.
 */
export async function evaluateVehiclePaper(
  deps: { extractor: DocumentExtractor; registry: KybVerification },
  subject: VehiclePaperSubject,
  document: { id: string; documentType: VehicleDocumentType; mimeType: string },
  bytes: Buffer,
): Promise<VehiclePaperDraft> {
  const { vehicle, expectedOwner, applicantType } = subject;
  const kind = document.documentType;
  const name = VEHICLE_DOCUMENT_NAME[kind];
  const ownerCompared = comparesOwner(applicantType, kind);
  const draft: VehiclePaperDraft = {
    outcome: 'passed', reason: null, summary: '', steps: [], mismatchedFields: [], licencePlate: null, licenceMake: null,
    licenceModel: null, licenceOwner: null, licenceExpiry: null, registryOwner: null, provider: null, mismatches: [],
  };
  const step = (entry: VehicleCheckStep) => draft.steps.push(entry);
  const fail = (reason: VehicleCheckReason, summary: string): VehiclePaperDraft => ({ ...draft, outcome: 'failed', reason, summary });

  const extraction = await deps.extractor.extract({
    documentId: document.id,
    // The reader knows the licence's and the proof of ownership's layouts; a roadworthiness certificate prints the same particulars.
    documentType: kind === 'roadworthiness_certificate' ? 'vehicle_license' : kind,
    mimeType: document.mimeType,
    bytes,
  });
  if (extraction.outcome === 'unavailable') {
    const summary = `Document reader unavailable (${extraction.engineVersion}).`;
    step({ step: 'ocr', verdict: 'unavailable', summary, provider: extraction.engine });
    return fail('reader_unavailable', summary);
  }

  const read = (field: ExtractionField) => readConfident(extraction, field);
  const plate = read('registration_number');
  draft.licencePlate = plate ? normalizePlate(plate) : null;
  draft.licenceMake = read('vehicle_make');
  draft.licenceModel = read('vehicle_model');
  draft.licenceOwner = read('owner_name');
  draft.licenceExpiry = validIsoDate(read('expiry_date'));
  if (extraction.outcome === 'rejected' || !draft.licencePlate || (ownerCompared && !draft.licenceOwner)) {
    const missing = [!draft.licencePlate && 'registration number', ownerCompared && !draft.licenceOwner && "owner's name"].filter(Boolean).join(' and ');
    const summary = extraction.outcome === 'rejected'
      ? 'The document reader refused the file.'
      : `The ${missing} could not be read with enough confidence.`;
    step({ step: 'ocr', verdict: 'failed', summary, provider: extraction.engine });
    return fail('unreadable', summary);
  }
  step({ step: 'ocr', verdict: 'passed', summary: ownerCompared ? `Read the plate ${draft.licencePlate} and the owner's name.` : `Read the plate ${draft.licencePlate}.`, provider: extraction.engine });

  const typedPlate = normalizePlate(vehicle.registrationNumber);
  if (draft.licencePlate !== typedPlate) {
    const summary = `The ${name} reads plate ${draft.licencePlate}, the vehicle was entered as ${typedPlate}.`;
    step({ step: 'details_match', verdict: 'failed', summary, provider: null });
    return fail('plate_mismatch', summary);
  }
  const mismatched = detailMismatches(vehicle, {
    make: draft.licenceMake,
    model: draft.licenceModel,
    chassis: read('chassis_number'),
    engine: read('engine_number'),
    color: read('vehicle_color'),
  });
  if (mismatched.length > 0) {
    const summary = `The ${name} and the typed vehicle disagree on: ${mismatched.map((m) => m.label).join(', ')}.`;
    step({ step: 'details_match', verdict: 'failed', summary, provider: null });
    return {
      ...fail('details_mismatch', summary),
      mismatchedFields: mismatched.map((m) => m.field),
      mismatches: mismatched.map(({ field, entered, read: found }) => ({ field, entered, read: found })),
    };
  }
  step({ step: 'details_match', verdict: 'passed', summary: `The plate and the vehicle details on the ${name} match.`, provider: null });

  if (ownerCompared && !expectedOwner.trim()) {
    const summary = `No owner name is on file to compare with the ${name}. An admin compares it by eye.`;
    step({ step: 'owner_match', verdict: 'unavailable', summary, provider: null });
    return { ...draft, outcome: 'review', reason: 'owner_mismatch', summary };
  }
  if (ownerCompared) {
    if (!vehicleOwnerMatches(applicantType, expectedOwner, draft.licenceOwner)) {
      const summary = `The ${name} names "${draft.licenceOwner}" as owner, the application says "${expectedOwner}".`;
      step({ step: 'owner_match', verdict: 'failed', summary, provider: null });
      return fail('owner_mismatch', summary);
    }
    step({ step: 'owner_match', verdict: 'passed', summary: `The owner's name on the ${name} matches the application.`, provider: null });
  }

  if (checksExpiry(kind)) {
    if (draft.licenceExpiry && draft.licenceExpiry < todayIso()) {
      const summary = `The ${name} expired on ${draft.licenceExpiry}.`;
      step({ step: 'expiry', verdict: 'failed', summary, provider: null });
      return fail('expired', summary);
    }
    step(draft.licenceExpiry
      ? { step: 'expiry', verdict: 'passed', summary: `Valid until ${draft.licenceExpiry}.`, provider: null }
      : { step: 'expiry', verdict: 'skipped', summary: 'No expiry date could be read.', provider: null });
  }

  if (!asksRegistry(kind)) return { ...draft, summary: `The ${name} and the application agree.` };

  const result = await deps.registry.verifyVehicleRegistration(
    { registrationNumber: typedPlate, chassisNumber: vehicle.chassisNumber, expectedOwnerName: ownerCompared ? expectedOwner : null, make: vehicle.make },
    subject.registrySubject,
  );
  if (result.verdict === 'unavailable' && result.provider === 'none' && result.summary === NO_REGISTRY_FOR_CHECK) {
    const summary = `No registry is configured for vehicle registrations. An admin compares the ${name} with the application.`;
    step({ step: 'registry', verdict: 'unavailable', summary, provider: null });
    return { ...draft, outcome: 'review', reason: 'registry_unsupported', summary };
  }
  draft.provider = result.provider === 'none' ? null : result.provider;
  draft.registryOwner = fieldOf(result, 'Registered owner');
  const verdict = registryVerdict(result, ownerCompared ? { applicantType, expectedOwner } : null, vehicle.make);
  if (verdict.reason) {
    step({
      step: 'registry',
      verdict: verdict.reason === 'provider_unavailable' ? 'unavailable' : 'failed',
      summary: verdict.summary,
      provider: draft.provider,
    });
    return fail(verdict.reason, verdict.summary);
  }
  step({ step: 'registry', verdict: 'passed', summary: ownerCompared ? 'The registry holds this plate under the applicant.' : 'The registry holds this plate for this vehicle.', provider: draft.provider });
  return { ...draft, summary: `The ${name}, the application and the registry agree.` };
}

/** The registry's owner is compared only where the document's was; make and chassis always. */
function registryVerdict(
  result: KybCheckResult,
  owner: { applicantType: OnboardingApplicantType; expectedOwner: string } | null,
  make: string,
): { reason: VehicleCheckReason | null; summary: string } {
  if (result.verdict === 'not_found') return { reason: 'registry_not_found', summary: result.summary };
  if (result.verdict === 'unavailable') return { reason: 'provider_unavailable', summary: result.summary };
  const registered = fieldOf(result, 'Registered owner');
  if (owner && !vehicleOwnerMatches(owner.applicantType, owner.expectedOwner, registered)) {
    return { reason: 'registry_mismatch', summary: `The registry holds the plate under "${registered ?? 'no name'}", the application says "${owner.expectedOwner}".` };
  }
  const registryMake = fieldOf(result, 'Vehicle make');
  if (registryMake && !vehicleWordsMatch(make, registryMake)) {
    return { reason: 'registry_mismatch', summary: `The registry holds a ${registryMake}, the vehicle was entered as a ${make}.` };
  }
  const chassis = result.fields.find((field) => field.name === 'Chassis number');
  if (chassis && chassis.actual !== null && !chassis.matched) {
    return { reason: 'registry_mismatch', summary: 'The registry holds a different chassis number.' };
  }
  return { reason: null, summary: '' };
}

function detailMismatches(
  vehicle: VehiclePaperSubject['vehicle'],
  paper: { make: string | null; model: string | null; chassis: string | null; engine: string | null; color: string | null },
): { field: VehicleDetailField; label: string; entered: string; read: string }[] {
  const out: { field: VehicleDetailField; label: string; entered: string; read: string }[] = [];
  const add = (field: VehicleDetailField, label: string, entered: string, read: string) => out.push({ field, label, entered, read });
  if (paper.make && !vehicleWordsMatch(vehicle.make, paper.make)) add('make', `make ("${paper.make}" vs "${vehicle.make}")`, vehicle.make, paper.make);
  if (paper.model && !vehicleWordsMatch(vehicle.model, paper.model)) add('model', `model ("${paper.model}" vs "${vehicle.model}")`, vehicle.model, paper.model);
  if (paper.chassis && vehicle.chassisNumber && serial(paper.chassis) !== serial(vehicle.chassisNumber)) {
    add('chassis_number', 'chassis number', vehicle.chassisNumber, paper.chassis);
  }
  if (paper.engine && vehicle.engineNumber && serial(paper.engine) !== serial(vehicle.engineNumber)) {
    add('engine_number', 'engine number', vehicle.engineNumber, paper.engine);
  }
  if (paper.color && vehicle.color && colour(paper.color) !== colour(vehicle.color)) {
    add('color', `colour ("${paper.color}" vs "${vehicle.color}")`, vehicle.color, paper.color);
  }
  return out;
}

function colour(value: string): string {
  return value.toLowerCase().replace(/gray/g, 'grey').replace(/[^a-z]/g, '');
}

function serial(value: string): string {
  return value.replace(/[\s\-./]/g, '').toUpperCase();
}

function readConfident(extraction: DocumentExtraction, field: ExtractionField): string | null {
  const entry = extraction.fields.find((candidate) => candidate.field === field);
  const value = entry?.value?.trim();
  return value && entry && entry.confidence >= OCR_CONFIDENCE_FLOOR ? value : null;
}

function validIsoDate(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return Number.isNaN(new Date(`${value}T00:00:00Z`).getTime()) ? null : value;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function fieldOf(result: KybCheckResult, name: string): string | null {
  return result.fields.find((field) => field.name === name)?.actual ?? null;
}
