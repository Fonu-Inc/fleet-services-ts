import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import {
  DOCUMENT_EXTRACTOR,
  KYB_VERIFICATION,
  NO_REGISTRY_FOR_CHECK,
  normalizePlate,
  vehicleWordsMatch,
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
  StoredOnboardingApplicationVehicle,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  VEHICLE_CHECK_REPOSITORY,
  expectedVehicleOwner,
  vehicleOwnerMatches,
  type StoredVehicleCheck,
  type VehicleCheckReason,
  type VehicleCheckRepository,
  type VehicleCheckStep,
  type VehicleDetailField,
} from '@auth/onboarding/domain/onboarding-vehicle-check';
import { OCR_CONFIDENCE_FLOOR } from './owner-operator-id-check.service';

type Draft = Pick<
  StoredVehicleCheck,
  | 'outcome' | 'reason' | 'summary' | 'steps' | 'mismatchedFields' | 'licencePlate' | 'licenceMake'
  | 'licenceModel' | 'licenceOwner' | 'licenceExpiry' | 'registryOwner' | 'provider'
>;

/**
 * Reads a vehicle licence, compares it with the typed vehicle and the applicant,
 * then asks the plate registry. Every attempt is stored, pass or fail.
 */
@Injectable()
export class OnboardingVehicleCheckService {
  private readonly logger = new Logger(OnboardingVehicleCheckService.name);

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(DOCUMENT_EXTRACTOR) private readonly extractor: DocumentExtractor,
    @Inject(KYB_VERIFICATION) private readonly registry: KybVerification,
    @Inject(VEHICLE_CHECK_REPOSITORY) private readonly checks: VehicleCheckRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async run(
    application: StoredOnboardingApplication,
    vehicle: StoredOnboardingApplicationVehicle,
    document: StoredOnboardingApplicationDocument,
    bytes: Buffer,
  ): Promise<StoredVehicleCheck | null> {
    // An environment without the reader skips the upload check; the submit-time checks still ask the registry.
    if (!this.config.documentExtraction.serviceUrl) {
      this.logger.warn(`vehicle_check_skipped:${application.reference}:reader_not_configured`);
      return null;
    }
    const expectedOwner = expectedVehicleOwner(application);
    const draft = await this.evaluate(application, vehicle, document, bytes, expectedOwner);
    const check: StoredVehicleCheck = {
      ...draft,
      id: this.ids.generate(),
      applicationId: application.id,
      vehicleId: vehicle.id,
      documentId: document.id,
      applicationReference: application.reference,
      applicantType: application.applicantType,
      registrationNumber: normalizePlate(vehicle.registrationNumber),
      make: vehicle.make,
      model: vehicle.model,
      chassisNumber: vehicle.chassisNumber,
      engineNumber: vehicle.engineNumber,
      expectedOwner,
      fileKey: document.fileKey,
      fileName: document.documentName,
      mimeType: document.mimeType,
      applicantName: application.applicantType === 'owner_operator' ? application.contactFullName : application.organizationName,
      email: application.businessEmail,
      phone: application.organizationPhone,
      verifiedBy: null,
      verifiedAt: null,
      createdAt: new Date(),
    };
    await this.checks.save(check);
    if (check.reason) this.logger.warn(`vehicle_check_${check.outcome}:${application.reference}:${check.reason}`);
    return check;
  }

  private async evaluate(
    application: StoredOnboardingApplication,
    vehicle: StoredOnboardingApplicationVehicle,
    document: StoredOnboardingApplicationDocument,
    bytes: Buffer,
    expectedOwner: string,
  ): Promise<Draft> {
    const draft: Draft = {
      outcome: 'passed', reason: null, summary: '', steps: [], mismatchedFields: [], licencePlate: null, licenceMake: null,
      licenceModel: null, licenceOwner: null, licenceExpiry: null, registryOwner: null, provider: null,
    };
    const step = (entry: VehicleCheckStep) => draft.steps.push(entry);
    const fail = (reason: VehicleCheckReason, summary: string): Draft => ({ ...draft, outcome: 'failed', reason, summary });

    const extraction = await this.extractor.extract({
      documentId: document.id,
      documentType: 'vehicle_license',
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
    if (extraction.outcome === 'rejected' || !draft.licencePlate || !draft.licenceOwner) {
      const missing = [!draft.licencePlate && 'registration number', !draft.licenceOwner && "owner's name"].filter(Boolean).join(' and ');
      const summary = extraction.outcome === 'rejected'
        ? 'The document reader refused the file.'
        : `The ${missing} could not be read with enough confidence.`;
      step({ step: 'ocr', verdict: 'failed', summary, provider: extraction.engine });
      return fail('unreadable', summary);
    }
    step({ step: 'ocr', verdict: 'passed', summary: `Read the plate ${draft.licencePlate} and the owner's name.`, provider: extraction.engine });

    const typedPlate = normalizePlate(vehicle.registrationNumber);
    if (draft.licencePlate !== typedPlate) {
      const summary = `The licence reads plate ${draft.licencePlate}, the vehicle was entered as ${typedPlate}.`;
      step({ step: 'details_match', verdict: 'failed', summary, provider: null });
      return fail('plate_mismatch', summary);
    }
    const mismatched = detailMismatches(vehicle, {
      make: draft.licenceMake,
      model: draft.licenceModel,
      chassis: read('chassis_number'),
      engine: read('engine_number'),
    });
    if (mismatched.length > 0) {
      const summary = `The licence and the typed vehicle disagree on: ${mismatched.map((m) => m.label).join(', ')}.`;
      step({ step: 'details_match', verdict: 'failed', summary, provider: null });
      return { ...fail('details_mismatch', summary), mismatchedFields: mismatched.map((m) => m.field) };
    }
    step({ step: 'details_match', verdict: 'passed', summary: 'The plate and the vehicle details on the licence match.', provider: null });

    if (!vehicleOwnerMatches(application.applicantType, expectedOwner, draft.licenceOwner)) {
      const summary = `The licence names "${draft.licenceOwner}" as owner, the application says "${expectedOwner}".`;
      step({ step: 'owner_match', verdict: 'failed', summary, provider: null });
      return fail('owner_mismatch', summary);
    }
    step({ step: 'owner_match', verdict: 'passed', summary: "The owner's name on the licence matches the application.", provider: null });

    if (draft.licenceExpiry) {
      if (draft.licenceExpiry < todayIso()) {
        const summary = `The licence expired on ${draft.licenceExpiry}.`;
        step({ step: 'expiry', verdict: 'failed', summary, provider: null });
        return fail('expired', summary);
      }
      step({ step: 'expiry', verdict: 'passed', summary: `Valid until ${draft.licenceExpiry}.`, provider: null });
    } else {
      step({ step: 'expiry', verdict: 'skipped', summary: 'No expiry date could be read.', provider: null });
    }

    const result = await this.registry.verifyVehicleRegistration(
      { registrationNumber: typedPlate, chassisNumber: vehicle.chassisNumber, expectedOwnerName: expectedOwner, make: vehicle.make },
      { subjectType: 'application', subjectId: application.id },
    );
    if (result.verdict === 'unavailable' && result.provider === 'none' && result.summary === NO_REGISTRY_FOR_CHECK) {
      const summary = 'No registry is configured for vehicle registrations. An admin compares the licence with the application.';
      step({ step: 'registry', verdict: 'unavailable', summary, provider: null });
      return { ...draft, outcome: 'review', reason: 'registry_unsupported', summary };
    }
    draft.provider = result.provider === 'none' ? null : result.provider;
    draft.registryOwner = fieldOf(result, 'Registered owner');
    const verdict = registryVerdict(result, application.applicantType, expectedOwner, vehicle.make);
    if (verdict.reason) {
      step({
        step: 'registry',
        verdict: verdict.reason === 'provider_unavailable' ? 'unavailable' : 'failed',
        summary: verdict.summary,
        provider: draft.provider,
      });
      return fail(verdict.reason, verdict.summary);
    }
    step({ step: 'registry', verdict: 'passed', summary: 'The registry holds this plate under the applicant.', provider: draft.provider });
    return { ...draft, summary: 'The licence, the application and the registry agree.' };
  }
}

/** The registry's owner is compared the way the licence's was: word for word for a person, by company name otherwise. */
function registryVerdict(
  result: KybCheckResult,
  applicantType: StoredOnboardingApplication['applicantType'],
  expectedOwner: string,
  make: string,
): { reason: VehicleCheckReason | null; summary: string } {
  if (result.verdict === 'not_found') return { reason: 'registry_not_found', summary: result.summary };
  if (result.verdict === 'unavailable') return { reason: 'provider_unavailable', summary: result.summary };
  const owner = fieldOf(result, 'Registered owner');
  if (!vehicleOwnerMatches(applicantType, expectedOwner, owner)) {
    return { reason: 'registry_mismatch', summary: `The registry holds the plate under "${owner ?? 'no name'}", the application says "${expectedOwner}".` };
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
  vehicle: StoredOnboardingApplicationVehicle,
  licence: { make: string | null; model: string | null; chassis: string | null; engine: string | null },
): { field: VehicleDetailField; label: string }[] {
  const out: { field: VehicleDetailField; label: string }[] = [];
  if (licence.make && !vehicleWordsMatch(vehicle.make, licence.make)) out.push({ field: 'make', label: `make ("${licence.make}" vs "${vehicle.make}")` });
  if (licence.model && !vehicleWordsMatch(vehicle.model, licence.model)) out.push({ field: 'model', label: `model ("${licence.model}" vs "${vehicle.model}")` });
  if (licence.chassis && vehicle.chassisNumber && serial(licence.chassis) !== serial(vehicle.chassisNumber)) {
    out.push({ field: 'chassis_number', label: 'chassis number' });
  }
  if (licence.engine && vehicle.engineNumber && serial(licence.engine) !== serial(vehicle.engineNumber)) {
    out.push({ field: 'engine_number', label: 'engine number' });
  }
  return out;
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
