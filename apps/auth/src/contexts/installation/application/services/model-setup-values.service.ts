import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { SqlModelSetupValuesStore } from '@auth/installation/infrastructure/device-guides/sql-model-setup-values.store';
import {
  NO_OVERRIDES, PLATFORM_VALUE_KEYS, apnProblem, isPlatformValueKey, overrideField, overrideProblem, platformValues,
  type ModelSetupOverrides, type PlatformValue,
} from '@auth/installation/domain/platform-values';

export class SetupValueError extends Error {
  constructor(readonly field: string, message: string) {
    super(message);
    this.name = 'SetupValueError';
  }
}

export class SetupModelNotFoundError extends Error {
  constructor() {
    super('Device model not found');
    this.name = 'SetupModelNotFoundError';
  }
}

/** The intervals, heartbeat and APN the platform fills into setup commands, with per-model overrides. */
@Injectable()
export class ModelSetupValuesService {
  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(SqlModelSetupValuesStore) private readonly store: SqlModelSetupValuesStore,
  ) {}

  values(overrides: ModelSetupOverrides = NO_OVERRIDES): PlatformValue[] {
    const d = this.config.trackerSetup;
    return platformValues(d.ranges, d.apn, overrides);
  }

  async forCatalogIds(ids: (string | null)[]): Promise<(id: string | null) => PlatformValue[]> {
    const found = await this.store.many(ids.filter((id): id is string => !!id));
    return (id) => this.values((id && found.get(id)) || NO_OVERRIDES);
  }

  async view(catalogId: string) {
    const own = await this.store.get(catalogId);
    if (!own) throw new SetupModelNotFoundError();
    return { deviceModelId: catalogId, platformValues: this.values(own) };
  }

  /** Each key set to a value overrides the default; null clears the override. Unknown keys are refused. */
  async update(catalogId: string, input: Record<string, unknown>) {
    const own = await this.store.get(catalogId);
    if (!own) throw new SetupModelNotFoundError();
    const ranges = this.config.trackerSetup.ranges;
    const next: ModelSetupOverrides = { ...own };
    for (const [key, raw] of Object.entries(input ?? {})) {
      if (!isPlatformValueKey(key)) throw new SetupValueError(key, `Unknown setting; use ${PLATFORM_VALUE_KEYS.join(', ')}`);
      const field = overrideField(key);
      if (raw === null || raw === '') {
        (next as Record<string, unknown>)[field] = null;
        continue;
      }
      if (key === 'apn') {
        const apn = String(raw).trim();
        const problem = apnProblem(apn);
        if (problem) throw new SetupValueError(key, problem);
        next.apn = apn;
        continue;
      }
      const value = typeof raw === 'number' ? raw : Number(String(raw).trim());
      const problem = overrideProblem(key, value, ranges);
      if (problem) throw new SetupValueError(key, problem);
      (next as Record<string, unknown>)[field] = value;
    }
    if (!(await this.store.save(catalogId, next))) throw new SetupModelNotFoundError();
    return { deviceModelId: catalogId, platformValues: this.values(next) };
  }
}
