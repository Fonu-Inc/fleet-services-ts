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
      if (check.applicationId === applicationId && !latest.has(key)) latest.set(key, structuredClone(check));
    }
    return [...latest.values()];
  }

  async attemptsForApplication(applicationId: string): Promise<StoredVehicleCheck[]> {
    return this.newestFirst()
      .filter((check) => check.applicationId === applicationId)
      .map((check) => structuredClone(check));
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
