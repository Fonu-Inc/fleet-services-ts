import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from '@mikro-orm/postgresql';
import { AppConfigService } from '@shared/config';
import { getAuthOrm, PlatformIntegrationCredentialRecord } from './contexts/auth/session/infrastructure/persistence/auth-orm';
import { PlatformIntegrationCredentialStorageError, type PlatformIntegrationCredentialsRepository, type StoredPlatformIntegrationCredential } from './platform-integration-credentials.repository';

type StorageOperation = ConstructorParameters<typeof PlatformIntegrationCredentialStorageError>[0];

function map(record: PlatformIntegrationCredentialRecord): StoredPlatformIntegrationCredential {
  return {
    serviceKey: record.serviceKey,
    category: record.category,
    enabled: record.enabled,
    secretCiphertext: record.secretCiphertext,
    secretPreview: record.secretPreview,
    config: record.config ?? {},
    status: record.status as StoredPlatformIntegrationCredential['status'],
    lastTestedAt: record.lastTestedAt?.toISOString() ?? null,
    lastError: record.lastError,
    updatedAt: record.updatedAt.toISOString(),
  };
}

@Injectable()
export class MikroPlatformIntegrationCredentialsRepository implements PlatformIntegrationCredentialsRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  list(): Promise<StoredPlatformIntegrationCredential[]> {
    return this.stored('list', async (em) =>
      (await em.find(PlatformIntegrationCredentialRecord, {}, { orderBy: { serviceKey: 'asc' } })).map(map),
    );
  }

  findByServiceKey(serviceKey: string): Promise<StoredPlatformIntegrationCredential | null> {
    return this.stored('find', async (em) => {
      const record = await em.findOne(PlatformIntegrationCredentialRecord, { serviceKey });
      return record ? map(record) : null;
    });
  }

  async save(value: StoredPlatformIntegrationCredential): Promise<void> {
    await this.stored('save', (em) =>
      em.upsert(PlatformIntegrationCredentialRecord, {
        serviceKey: value.serviceKey,
        category: value.category,
        enabled: value.enabled,
        secretCiphertext: value.secretCiphertext,
        secretPreview: value.secretPreview,
        config: value.config,
        status: value.status,
        lastTestedAt: value.lastTestedAt ? new Date(value.lastTestedAt) : null,
        lastError: value.lastError,
        updatedAt: new Date(value.updatedAt),
      }),
    );
  }

  private async stored<T>(operation: StorageOperation, work: (em: EntityManager) => Promise<T>): Promise<T> {
    try {
      const orm = await getAuthOrm(this.config.db);
      return await work(orm.em.fork());
    } catch (error) {
      throw new PlatformIntegrationCredentialStorageError(operation, error);
    }
  }
}
