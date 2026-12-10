import { Inject, Injectable } from '@nestjs/common';
import {
  BUNDLE_ALLOCATION_REPOSITORY,
  type BundleAllocationRepository,
  type UsageTrackedAllocation,
} from './bundle-allocation.repository';
import type { CarrierUsageReading } from './carrier-usage-feed';
import { SIM_USAGE_REPOSITORY, type SimUsageRepository } from '@auth/sims/domain/sim-usage.repository';

/**
 * Writes carrier usage readings onto the active allocation of each number and
 * onto its SIM, which is what the bundles Usage column, Total Data Used and the
 * device sheet's SIM Data Usage read.
 */
@Injectable()
export class RecordBundleUsageUseCase {
  constructor(
    @Inject(BUNDLE_ALLOCATION_REPOSITORY) private readonly allocations: BundleAllocationRepository,
    @Inject(SIM_USAGE_REPOSITORY) private readonly sims: SimUsageRepository,
  ) {}

  async execute(active: UsageTrackedAllocation[], readings: CarrierUsageReading[], now = new Date()): Promise<number> {
    const byNumber = new Map(active.map((a) => [a.mobileNumber, a]));
    let recorded = 0;
    for (const reading of readings) {
      const allocation = byNumber.get(reading.mobileNumber);
      if (!allocation || !Number.isFinite(reading.usedMb)) continue;
      if (await this.allocations.recordUsage(allocation.id, reading.usedMb, now)) recorded++;
      await this.sims.recordSimUsage(allocation.tenantId, reading.mobileNumber, reading.usedMb, reading.observedAt);
    }
    return recorded;
  }
}
