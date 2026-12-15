import { Inject, Injectable, Optional } from '@nestjs/common';
import { DuplicateChecks } from '../../../../duplicate-checks';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  PER_VEHICLE_DOCUMENT_TYPES,
  type OnboardingApplicationRepository,
  type StoredOnboardingApplicationVehicle,
  type VehicleDocumentType,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { assertApplicationEditable } from '@auth/onboarding/domain/onboarding-application.support';
import {
  OnboardingValidationError,
  validateEngineCapacity,
  validateOdometerReading,
  validateRegistrationNumber,
  validateVehicleSerial,
  validateVehiclePurchaseType,
  validateVehicleTextField,
  validateVehicleType,
  validateVehicleYear,
} from '@auth/onboarding/domain/onboarding-application.validation';
import {
  parseOnboardingVehicleCsv,
  type OnboardingVehicleCsvRow,
} from '@auth/onboarding/domain/onboarding-vehicle-csv';
import {
  inspectDocumentFile,
  type UploadedDocumentFile,
} from '@auth/onboarding/domain/onboarding-document-file';
import { loadApplicationView } from './support/load-application-view';
import { touchApplication } from './support/touch-application';
import { GetOnboardingApplicationUseCase } from './get-onboarding-application.use-case';
import { UploadOnboardingApplicationDocumentUseCase, vehicleRefusal } from './upload-onboarding-application-document.use-case';
import {
  VEHICLE_DOCUMENT_NAME,
  VehicleCheckRefusedError,
  applicantVehicleCheck,
  type ApplicantVehicleCheck,
} from '@auth/onboarding/domain/onboarding-vehicle-check';

export class VehicleNotFoundError extends Error {
  constructor() {
    super('Vehicle not found');
    this.name = 'VehicleNotFoundError';
  }
}

export class DuplicateVehicleError extends Error {
  constructor(registrationNumber: string) {
    super(`${registrationNumber} has already been added to this application`);
    this.name = 'DuplicateVehicleError';
  }
}

export type VehicleCommand = {
  registrationNumber: unknown;
  vehicleType: unknown;
  make: unknown;
  model: unknown;
  year?: unknown;
  engineNumber?: unknown;
  chassisNumber?: unknown;
  color?: unknown;
  engineCapacity?: unknown;
  odometerReading?: unknown;
  purchaseType?: unknown;
  purchaseTypeOther?: unknown;
};

/** The multipart field each paper arrives in, which is also the field an error names. */
export const VEHICLE_DOCUMENT_FIELDS: Record<VehicleDocumentType, string> = {
  vehicle_license: 'vehicleLicense',
  proof_of_ownership: 'proofOfOwnership',
  roadworthiness_certificate: 'roadworthiness',
};

export type VehicleDocumentFiles = Partial<Record<VehicleDocumentType, UploadedDocumentFile>>;

@Injectable()
export class AddApplicationVehicleUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
    @Inject(ID_GENERATOR) private readonly idGenerator: IdGenerator,
    @Inject(UploadOnboardingApplicationDocumentUseCase)
    private readonly uploadDocument: UploadOnboardingApplicationDocumentUseCase,
    @Optional() @Inject(DuplicateChecks) private readonly duplicates?: DuplicateChecks,
  ) {}

  /**
   * A vehicle joins the application together with its licence, proof of ownership and roadworthiness certificate.
   * The files are checked before anything is saved, and the vehicle is taken back out if an upload still fails,
   * so no vehicle is left without its papers. A paper the checks refused stays for the applicant to replace.
   */
  async execute(input: {
    applicationId: string;
    applicationToken: string;
    vehicle: VehicleCommand;
    files: VehicleDocumentFiles;
  }) {
    const application = await this.getApplication.resolve(
      input.applicationId,
      input.applicationToken,
    );
    assertApplicationEditable(application);

    const details = validateVehicleDetails(input.vehicle);
    const files = PER_VEHICLE_DOCUMENT_TYPES.map((documentType) => {
      const file = input.files[documentType];
      if (!file) {
        const name = VEHICLE_DOCUMENT_NAME[documentType];
        throw new OnboardingValidationError(VEHICLE_DOCUMENT_FIELDS[documentType], `${name[0]!.toUpperCase()}${name.slice(1)} document is required`);
      }
      inspectDocumentFile(documentType, file);
      return { documentType, file };
    });
    if (await duplicatesRefused(this.duplicates)) {
      const clash = await this.applications.findVehicleByRegistration(application.id, details.registrationNumber);
      if (clash) throw new DuplicateVehicleError(details.registrationNumber);
    }

    const now = new Date();
    const vehicleId = this.idGenerator.generate();
    await this.applications.saveVehicle({
      id: vehicleId,
      applicationId: application.id,
      ...details,
      createdAt: now,
      updatedAt: now,
    });

    const refusals: VehicleCheckRefusedError[] = [];
    const checks: ApplicantVehicleCheck[] = [];
    let stored: Awaited<ReturnType<UploadOnboardingApplicationDocumentUseCase['execute']>> | null = null;
    try {
      for (const { documentType, file } of files) {
        try {
          stored = await this.uploadDocument.execute({
            applicationId: application.id,
            applicationToken: input.applicationToken,
            documentType,
            vehicleId,
            file,
          });
          if (stored.vehicleCheck) checks.push(stored.vehicleCheck);
        } catch (error) {
          if (!(error instanceof VehicleCheckRefusedError)) throw error;
          refusals.push(error);
          checks.push(error.vehicleCheck);
        }
      }
    } catch (error) {
      await this.applications.deleteVehicle(vehicleId);
      throw error;
    }

    if (refusals.length > 0) {
      const lead = refusals.find((error) => !error.unavailable) ?? refusals[0]!;
      throw new VehicleCheckRefusedError(lead.message, lead.vehicleCheck, lead.unavailable, checks);
    }
    return {
      ...stored!,
      message: 'Vehicle added',
      ...(checks.length > 0 ? { vehicleCheck: checks[0], vehicleChecks: checks } : {}),
    };
  }
}

/** On unless the platform switched the duplicate checks off (dev). */
async function duplicatesRefused(duplicates?: DuplicateChecks): Promise<boolean> {
  return (await duplicates?.enabled()) ?? true;
}

@Injectable()
export class UpdateApplicationVehicleUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
    @Inject(UploadOnboardingApplicationDocumentUseCase)
    private readonly uploadDocument: UploadOnboardingApplicationDocumentUseCase,
    @Optional() @Inject(DuplicateChecks) private readonly duplicates?: DuplicateChecks,
  ) {}

  async execute(input: {
    applicationId: string;
    applicationToken: string;
    vehicleId: string;
    vehicle: VehicleCommand;
  }) {
    const application = await this.getApplication.resolve(
      input.applicationId,
      input.applicationToken,
    );
    assertApplicationEditable(application);

    const existing = await this.resolveVehicle(application.id, input.vehicleId);
    const details = validateVehicleDetails(input.vehicle);

    if (details.registrationNumber !== existing.registrationNumber && (await duplicatesRefused(this.duplicates))) {
      const clash = await this.applications.findVehicleByRegistration(
        application.id,
        details.registrationNumber,
      );
      if (clash) throw new DuplicateVehicleError(details.registrationNumber);
    }

    const updated = { ...existing, ...details, updatedAt: new Date() };
    await this.applications.saveVehicle(updated);

    // The papers on file were checked against the old details; what they are compared with changed, so they are checked again.
    const rechecked = checkedDetailsChanged(existing, updated)
      ? await this.uploadDocument.recheckVehicle(application, updated)
      : [];
    await touchApplication(this.applications, application);
    const failed = rechecked.find((check) => check.outcome === 'failed');
    if (failed) throw vehicleRefusal(failed, rechecked);

    return {
      status: true,
      message: 'Vehicle updated',
      data: await loadApplicationView(this.applications, application),
      ...(rechecked.length > 0
        ? { vehicleCheck: applicantVehicleCheck(rechecked[0]!), vehicleChecks: rechecked.map(applicantVehicleCheck) }
        : {}),
    };
  }

  private async resolveVehicle(
    applicationId: string,
    vehicleId: string,
  ): Promise<StoredOnboardingApplicationVehicle> {
    const vehicle = await this.applications.findVehicleById(vehicleId);
    if (!vehicle || vehicle.applicationId !== applicationId) {
      throw new VehicleNotFoundError();
    }
    return vehicle;
  }
}

@Injectable()
export class RemoveApplicationVehicleUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
  ) {}

  async execute(input: {
    applicationId: string;
    applicationToken: string;
    vehicleId: string;
  }) {
    const application = await this.getApplication.resolve(
      input.applicationId,
      input.applicationToken,
    );
    assertApplicationEditable(application);

    const vehicle = await this.applications.findVehicleById(input.vehicleId);
    if (!vehicle || vehicle.applicationId !== application.id) {
      throw new VehicleNotFoundError();
    }

    // Removing the vehicle takes its papers with it: a document filed against
    // a vehicle that no longer exists can never be reviewed or matched.
    await this.applications.deleteVehicle(vehicle.id);

    await touchApplication(this.applications, application);

    return {
      status: true,
      message: 'Vehicle removed',
      data: await loadApplicationView(this.applications, application),
    };
  }
}

@Injectable()
export class ImportApplicationVehiclesUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
    @Inject(ID_GENERATOR) private readonly idGenerator: IdGenerator,
  ) {}

  async execute(input: {
    applicationId: string;
    applicationToken: string;
    content: string;
  }) {
    const application = await this.getApplication.resolve(
      input.applicationId,
      input.applicationToken,
    );
    assertApplicationEditable(application);

    const parsed = parseOnboardingVehicleCsv(input.content);
    const existing = await this.applications.findVehiclesByApplicationId(
      application.id,
    );
    const byRegistration = new Map(
      existing.map((vehicle) => [vehicle.registrationNumber, vehicle]),
    );

    let created = 0;
    let updated = 0;
    const now = new Date();

    for (const row of parsed.rows) {
      const match = byRegistration.get(row.registrationNumber);
      // A re-upload of the same file corrects rows rather than duplicating the
      // fleet, so the registration is what identifies a vehicle, not the row.
      await this.applications.saveVehicle(
        match
          ? { ...match, ...toVehicleFields(row), updatedAt: now }
          : {
              id: this.idGenerator.generate(),
              applicationId: application.id,
              ...toVehicleFields(row),
              createdAt: now,
              updatedAt: now,
            },
      );
      if (match) updated += 1;
      else created += 1;
    }

    await touchApplication(this.applications, application);

    return {
      status: true,
      message: `${created} vehicle(s) added, ${updated} updated`,
      data: {
        created,
        updated,
        skipped: parsed.errors,
        application: await loadApplicationView(this.applications, application),
      },
    };
  }
}

function toVehicleFields(row: OnboardingVehicleCsvRow) {
  return {
    registrationNumber: row.registrationNumber,
    vehicleType: row.vehicleType,
    make: row.make,
    model: row.model,
    year: row.year,
    engineNumber: row.engineNumber,
    chassisNumber: row.chassisNumber,
    color: row.color,
    engineCapacity: row.engineCapacity,
    odometerReading: row.odometerReading,
    purchaseType: row.purchaseType,
    purchaseTypeOther: row.purchaseTypeOther,
  };
}

function checkedDetailsChanged(
  before: StoredOnboardingApplicationVehicle,
  after: StoredOnboardingApplicationVehicle,
): boolean {
  return (
    before.registrationNumber !== after.registrationNumber ||
    before.make !== after.make ||
    before.model !== after.model ||
    before.chassisNumber !== after.chassisNumber ||
    before.engineNumber !== after.engineNumber ||
    before.color !== after.color
  );
}

export function validateVehicleDetails(command: VehicleCommand) {
  const purchaseType = validateVehiclePurchaseType(command.purchaseType);
  const purchaseTypeOther = validateVehicleTextField(
    'purchaseTypeOther',
    'Purchase type detail',
    command.purchaseTypeOther,
    { required: false, max: 120 },
  );
  if (purchaseType === 'other' && purchaseTypeOther === null) {
    throw new OnboardingValidationError(
      'purchaseTypeOther',
      'Purchase type detail is required when purchase type is other',
    );
  }

  return {
    registrationNumber: validateRegistrationNumber(command.registrationNumber),
    vehicleType: validateVehicleType(command.vehicleType),
    make: requireVehicleText('make', 'Make', command.make, 80),
    model: requireVehicleText('model', 'Model', command.model, 80),
    year: validateVehicleYear(command.year),
    engineNumber: validateVehicleSerial('engineNumber', 'Engine number', command.engineNumber),
    chassisNumber: validateVehicleSerial('chassisNumber', 'Chassis number', command.chassisNumber),
    color: validateVehicleTextField('color', 'Colour', command.color, { required: false, max: 40 }),
    engineCapacity: validateEngineCapacity(command.engineCapacity),
    odometerReading: validateOdometerReading(command.odometerReading),
    purchaseType,
    purchaseTypeOther,
  };
}

function requireVehicleText(
  field: string,
  label: string,
  value: unknown,
  max: number,
): string {
  const text = validateVehicleTextField(field, label, value, {
    required: true,
    max,
  });
  if (text === null) {
    throw new OnboardingValidationError(field, `${label} is required`);
  }
  return text;
}
