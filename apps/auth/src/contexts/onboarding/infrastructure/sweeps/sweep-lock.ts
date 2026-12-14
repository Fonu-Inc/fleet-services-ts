import type { AppConfigService } from '@shared/config';
import { runIfLockFree } from '@shared/db';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';

/** Runs a sweep under its advisory lock so only one instance works at a time; `idle` when another holds it. */
export async function runSweepLocked<T>(
  config: AppConfigService,
  lockId: number,
  idle: T,
  task: () => Promise<T>,
): Promise<T> {
  if (config.persistence.backend !== 'mikro-orm') return task();
  const orm = await getAuthOrm(config.db);
  const result = await runIfLockFree(orm, lockId, task);
  return result.acquired ? result.value : idle;
}
