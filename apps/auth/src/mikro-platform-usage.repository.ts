import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from './contexts/auth/session/infrastructure/persistence/auth-orm';
import {
  FINAL_USAGE_OUTCOMES,
  insertPlatformUsageEvent,
  type PlatformUsageEvent,
  type PlatformUsageKind,
  type PlatformUsageRepository,
} from './platform-usage-events';

const FINAL_OUTCOME_LIST = FINAL_USAGE_OUTCOMES.map((outcome) => `'${outcome}'`).join(', ');

@Injectable()
export class MikroPlatformUsageRepository implements PlatformUsageRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private async connection() {
    const orm = await getAuthOrm(this.config.db);
    return orm.em.fork().getConnection();
  }

  async append(event: PlatformUsageEvent): Promise<{ id: string; created: boolean }> {
    const connection = await this.connection();
    const id = await insertPlatformUsageEvent((sql, params) => connection.execute(sql, params), event);
    if (id) return { id, created: true };
    const [existing] = (await connection.execute('select id from platform_usage_events where source_id = ?', [event.sourceId])) as Array<{ id: string }>;
    return { id: existing.id, created: false };
  }

  async recordOutcome(kind: PlatformUsageKind, provider: string, providerReference: string, outcome: string): Promise<boolean> {
    const connection = await this.connection();
    const result = (await connection.execute(
      `update platform_usage_events set outcome = ?
        where kind = ? and provider = ? and provider_reference = ?
          and outcome not in (${FINAL_OUTCOME_LIST}) and outcome <> ?`,
      [outcome, kind, provider, providerReference, outcome],
      'run',
    )) as unknown as { affectedRows: number };
    return result.affectedRows > 0;
  }
}
