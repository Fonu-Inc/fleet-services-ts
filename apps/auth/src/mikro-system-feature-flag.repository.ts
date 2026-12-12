import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import {
  SystemFeatureFlagRecord,
  getAuthOrm,
} from './contexts/auth/session/infrastructure/persistence/auth-orm';
import {
  buildDefaultSystemFeatureFlags,
  type SystemFeatureFlag,
  type SystemFeatureFlagRepository,
} from './system-feature-flag.repository';

@Injectable()
export class MikroSystemFeatureFlagRepository
  implements SystemFeatureFlagRepository
{
  private seeded = false;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async list(): Promise<SystemFeatureFlag[]> {
    await this.ensureSeeded();

    const orm = await getAuthOrm(this.config.db);
    const em = orm.em.fork();
    const records = await em.find(
      SystemFeatureFlagRecord,
      {},
      { orderBy: { featureName: 'asc' } },
    );

    return records.map(withDefaults);
  }

  async findByFeatureKey(featureKey: string): Promise<SystemFeatureFlag | null> {
    await this.ensureSeeded();

    const orm = await getAuthOrm(this.config.db);
    const em = orm.em.fork();
    const record = await em.findOne(SystemFeatureFlagRecord, { featureKey });
    return record ? withDefaults(record) : null;
  }

  async save(flag: SystemFeatureFlag): Promise<void> {
    const orm = await getAuthOrm(this.config.db);
    const em = orm.em.fork();
    await em.upsert(SystemFeatureFlagRecord, flag);
  }

  private async ensureSeeded(): Promise<void> {
    if (this.seeded) return;
    const orm = await getAuthOrm(this.config.db);
    const em = orm.em.fork();
    const existing = new Set(
      (await em.find(SystemFeatureFlagRecord, {}, { fields: ['featureKey'] })).map((record) => record.featureKey),
    );
    for (const flag of buildDefaultSystemFeatureFlags()) {
      if (!existing.has(flag.featureKey)) await em.upsert(SystemFeatureFlagRecord, flag);
    }
    this.seeded = true;
  }
}

function withDefaults(record: SystemFeatureFlagRecord): SystemFeatureFlag {
  return {
    ...(record as unknown as SystemFeatureFlag),
    tenantId: null,
    scope: 'platform',
    parentKeys: Array.isArray(record.parentKeys) ? record.parentKeys : [],
    planCodes: Array.isArray(record.planCodes) && record.planCodes.length > 0 ? record.planCodes : null,
    phase: (record.phase as SystemFeatureFlag['phase']) ?? null,
  };
}
