import { Global, Module } from '@nestjs/common';
import { AppConfigService, ConfigModule } from '@shared/config';
import { OBJECT_UPLOAD_SINK } from '@shared/object-storage';
import { InMemoryPlatformUsageRepository } from '../../in-memory-platform-usage.repository';
import { MikroPlatformUsageRepository } from '../../mikro-platform-usage.repository';
import { PLATFORM_USAGE_REPOSITORY } from '../../platform-usage-events';
import { ObjectUploadUsageSink } from './application/object-upload-usage.sink';
import { StorageUsageSnapshotService } from './application/storage-usage-snapshot.service';
import { PLATFORM_USAGE_QUERY } from './domain/platform-usage-query';
import { InMemoryPlatformUsageQuery } from './infrastructure/in-memory-platform-usage.query';
import { MikroPlatformUsageQuery } from './infrastructure/mikro-platform-usage.query';

/** Global so the shared object storage service, wherever it is imported, reports uploads here. */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    InMemoryPlatformUsageRepository,
    MikroPlatformUsageRepository,
    {
      provide: PLATFORM_USAGE_REPOSITORY,
      inject: [InMemoryPlatformUsageRepository, MikroPlatformUsageRepository, AppConfigService],
      useFactory: (inMemory: InMemoryPlatformUsageRepository, mikro: MikroPlatformUsageRepository, config: AppConfigService) =>
        config.persistence.backend === 'mikro-orm' ? mikro : inMemory,
    },
    InMemoryPlatformUsageQuery,
    MikroPlatformUsageQuery,
    {
      provide: PLATFORM_USAGE_QUERY,
      inject: [InMemoryPlatformUsageQuery, MikroPlatformUsageQuery, AppConfigService],
      useFactory: (inMemory: InMemoryPlatformUsageQuery, mikro: MikroPlatformUsageQuery, config: AppConfigService) =>
        config.persistence.backend === 'mikro-orm' ? mikro : inMemory,
    },
    ObjectUploadUsageSink,
    { provide: OBJECT_UPLOAD_SINK, useExisting: ObjectUploadUsageSink },
    StorageUsageSnapshotService,
  ],
  exports: [PLATFORM_USAGE_REPOSITORY, PLATFORM_USAGE_QUERY, OBJECT_UPLOAD_SINK],
})
export class PlatformUsageModule {}
