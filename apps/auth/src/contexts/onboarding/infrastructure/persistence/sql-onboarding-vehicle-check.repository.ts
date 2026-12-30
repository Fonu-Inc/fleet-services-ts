import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type { StoredVehicleCheck, VehicleCheckRepository } from '@auth/onboarding/domain/onboarding-vehicle-check';
import type { VehicleDocumentType } from '@auth/onboarding/domain/onboarding-application.repository';

type Row = Record<string, any>;

const isoDate = (value: unknown): string | null => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};

export const toVehicleCheck = (r: Row): StoredVehicleCheck => ({
  id: r.id,
  applicationId: r.application_id,
  vehicleId: r.vehicle_id,
  documentId: r.document_id,
  documentType: r.document_type ?? 'vehicle_license',
  applicationReference: r.application_reference,
  applicantType: r.applicant_type,
  outcome: r.outcome,
  reason: r.reason ?? null,
  summary: r.summary,
  mismatchedFields: r.mismatched_fields ?? [],
  mismatches: r.mismatches ?? [],
  tenantId: r.tenant_id ?? null,
  fileHash: r.file_hash ?? null,
  registrationNumber: r.registration_number,
  make: r.make,
  model: r.model,
  chassisNumber: r.chassis_number ?? null,
  engineNumber: r.engine_number ?? null,
  expectedOwner: r.expected_owner,
  licencePlate: r.licence_plate ?? null,
  licenceMake: r.licence_make ?? null,
  licenceModel: r.licence_model ?? null,
  licenceOwner: r.licence_owner ?? null,
  licenceExpiry: isoDate(r.licence_expiry),
  registryOwner: r.registry_owner ?? null,
  provider: r.provider ?? null,
  steps: r.steps ?? [],
  fileKey: r.file_key ?? null,
  fileName: r.file_name ?? null,
  mimeType: r.mime_type ?? null,
  applicantName: r.applicant_name,
  email: r.email,
  phone: r.phone,
  verifiedBy: r.verified_by ?? null,
  verifiedAt: r.verified_at ? new Date(r.verified_at) : null,
  createdAt: new Date(r.created_at),
});

@Injectable()
export class SqlOnboardingVehicleCheckRepository implements VehicleCheckRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private async sql<T = Row>(query: string, params: unknown[] = []): Promise<T[]> {
    return (await getAuthOrm(this.config.db)).em.fork().getConnection().execute<T[]>(query, params);
  }

  async save(c: StoredVehicleCheck): Promise<void> {
    await this.sql(
      `insert into onboarding_vehicle_checks (id, application_id, vehicle_id, document_id, document_type, application_reference, applicant_type,
        outcome, reason, summary, mismatched_fields, registration_number, make, model, chassis_number, engine_number, expected_owner,
        licence_plate, licence_make, licence_model, licence_owner, licence_expiry, registry_owner, provider, steps,
        file_key, file_name, mime_type, applicant_name, email, phone, verified_by, verified_at, created_at, mismatches, tenant_id, file_hash)
      values (?,?,?,?,?,?,?,?,?,?,?::jsonb,?,?,?,?,?,?,?,?,?,?,?,?,?,?::jsonb,?,?,?,?,?,?,?::jsonb,?,?,?::jsonb,?,?)
      on conflict (id) do update set verified_by = excluded.verified_by, verified_at = excluded.verified_at`,
      [c.id, c.applicationId, c.vehicleId, c.documentId, c.documentType, c.applicationReference, c.applicantType,
        c.outcome, c.reason, c.summary, JSON.stringify(c.mismatchedFields), c.registrationNumber, c.make, c.model,
        c.chassisNumber, c.engineNumber, c.expectedOwner, c.licencePlate, c.licenceMake, c.licenceModel, c.licenceOwner,
        c.licenceExpiry, c.registryOwner, c.provider, JSON.stringify(c.steps), c.fileKey, c.fileName, c.mimeType,
        c.applicantName, c.email, c.phone, c.verifiedBy ? JSON.stringify(c.verifiedBy) : null, c.verifiedAt, c.createdAt,
        JSON.stringify(c.mismatches ?? []), c.tenantId ?? null, c.fileHash ?? null],
    );
  }

  async findById(id: string): Promise<StoredVehicleCheck | null> {
    const [row] = await this.sql('select * from onboarding_vehicle_checks where id = ?', [id]);
    return row ? toVehicleCheck(row) : null;
  }

  async latestForDocument(vehicleId: string, documentType: VehicleDocumentType): Promise<StoredVehicleCheck | null> {
    const [row] = await this.sql(
      'select * from onboarding_vehicle_checks where vehicle_id = ? and document_type = ? order by created_at desc, id desc limit 1',
      [vehicleId, documentType],
    );
    return row ? toVehicleCheck(row) : null;
  }

  async latestPerDocument(applicationId: string): Promise<StoredVehicleCheck[]> {
    const rows = await this.sql(
      `select distinct on (vehicle_id, document_type) * from onboarding_vehicle_checks where application_id = ? and tenant_id is null
        order by vehicle_id, document_type, created_at desc, id desc`,
      [applicationId],
    );
    return rows.map(toVehicleCheck);
  }

  async attemptsForApplication(applicationId: string): Promise<StoredVehicleCheck[]> {
    const rows = await this.sql(
      'select * from onboarding_vehicle_checks where application_id = ? order by created_at desc, id desc',
      [applicationId],
    );
    return rows.map(toVehicleCheck);
  }

  async attemptsForTenant(tenantId: string): Promise<StoredVehicleCheck[]> {
    const rows = await this.sql(
      'select * from onboarding_vehicle_checks where tenant_id = ? and application_id is null order by created_at desc, id desc',
      [tenantId],
    );
    return rows.map(toVehicleCheck);
  }

  async latestForTenantVehicles(tenantId: string, vehicleIds: readonly string[]): Promise<StoredVehicleCheck[]> {
    if (vehicleIds.length === 0) return [];
    const rows = await this.sql(
      `select distinct on (vehicle_id, document_type) * from onboarding_vehicle_checks where tenant_id = ? and vehicle_id in (?)
        order by vehicle_id, document_type, created_at desc, id desc`,
      [tenantId, [...vehicleIds]],
    );
    return rows.map(toVehicleCheck);
  }

  async fileUsedOutsideTenant(fileHash: string, tenantId: string): Promise<boolean> {
    const [row] = await this.sql<{ used: boolean }>(
      `select exists(select 1 from onboarding_vehicle_checks where file_hash = ? and coalesce(tenant_id, '') <> ?)
        or exists(select 1 from onboarding_application_documents where file_hash = ? and coalesce(tenant_id, '') <> ?) as used`,
      [fileHash, tenantId, fileHash, tenantId],
    );
    return row?.used === true;
  }

  async latestPassedWithExpiry(vehicleId: string): Promise<StoredVehicleCheck[]> {
    const rows = await this.sql(
      `select distinct on (document_type) * from onboarding_vehicle_checks
        where vehicle_id = ? and outcome = 'passed' and licence_expiry is not null
        order by document_type, created_at desc, id desc`,
      [vehicleId],
    );
    return rows.map(toVehicleCheck);
  }
}
