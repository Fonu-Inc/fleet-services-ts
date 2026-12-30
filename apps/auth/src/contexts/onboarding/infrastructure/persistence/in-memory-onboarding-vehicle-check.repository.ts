import { Injectable } from '@nestjs/common';
import type { StoredVehicleCheck, VehicleCheckRepository } from '@auth/onboarding/domain/onboarding-vehicle-check';
import type { VehicleDocumentType } from '@auth/onboarding/domain/onboarding-application.repository';

@Injectable()
export class InMemoryOnboardingVehicleCheckRepository implements VehicleCheckRepository {
  private readonly checks = new Map<string, StoredVehicleCheck>();

  async save(check: StoredVehicleCheck): Promise<void> {
    this.checks.set(check.id, structuredClone(check));
  }

  async findById(id: string): Promise<StoredVehicleCheck | null> {
    const check = this.checks.get(id);
    return check ? structuredClone(check) : null;
  }

  async latestForDocument(vehicleId: string, documentType: VehicleDocumentType): Promise<StoredVehicleCheck | null> {
    const latest = this.newestFirst().find((check) => check.vehicleId === vehicleId && check.documentType === documentType);
    return latest ? structuredClone(latest) : null;
  }

  async latestPerDocument(applicationId: string): Promise<StoredVehicleCheck[]> {
    const latest = new Map<string, StoredVehicleCheck>();
    for (const check of this.newestFirst()) {
      const key = `${check.vehicleId}:${check.documentType}`;
      if (check.applicationId === applicationId && !check.tenantId && !latest.has(key)) latest.set(key, structuredClone(check));
    }
    return [...latest.values()];
  }

  async attemptsForApplication(applicationId: string): Promise<StoredVehicleCheck[]> {
    return this.newestFirst()
      .filter((check) => check.applicationId === applicationId)
      .map((check) => structuredClone(check));
  }

  async attemptsForTenant(tenantId: string): Promise<StoredVehicleCheck[]> {
    return this.newestFirst()
      .filter((check) => check.tenantId === tenantId && !check.applicationId)
      .map((check) => structuredClone(check));
  }

  async latestForTenantVehicles(tenantId: string, vehicleIds: readonly string[]): Promise<StoredVehicleCheck[]> {
    const latest = new Map<string, StoredVehicleCheck>();
    for (const check of this.newestFirst()) {
      const key = `${check.vehicleId}:${check.documentType}`;
      if (check.tenantId === tenantId && vehicleIds.includes(check.vehicleId) && !latest.has(key)) latest.set(key, structuredClone(check));
    }
    return [...latest.values()];
  }

  async fileUsedOutsideTenant(fileHash: string, tenantId: string): Promise<boolean> {
    return [...this.checks.values()].some((check) => check.fileHash === fileHash && check.tenantId !== tenantId);
  }

  async latestPassedWithExpiry(vehicleId: string): Promise<StoredVehicleCheck[]> {
    const latest = new Map<string, StoredVehicleCheck>();
    for (const check of this.newestFirst()) {
      if (check.vehicleId === vehicleId && check.outcome === 'passed' && check.licenceExpiry && !latest.has(check.documentType)) {
        latest.set(check.documentType, structuredClone(check));
      }
    }
    return [...latest.values()];
  }

  /** Every check, newest first, for the in-memory KYC review list. */
  all(): StoredVehicleCheck[] {
    return this.newestFirst().map((check) => structuredClone(check));
  }

  private newestFirst(): StoredVehicleCheck[] {
    return [...this.checks.values()].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
    );
  }
}
