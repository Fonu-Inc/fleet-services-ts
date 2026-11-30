import type { Provider } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { CreateSystemDeviceModelUseCase } from './application/use-cases/create-system-device-model.use-case';
import { DeleteSystemDeviceModelUseCase } from './application/use-cases/delete-system-device-model.use-case';
import { ExportSystemDeviceCatalogUseCase } from './application/use-cases/export-system-device-catalog.use-case';
import { GetSystemDeviceCatalogReferenceDataUseCase } from './application/use-cases/get-system-device-catalog-reference-data.use-case';
import { ListSystemDeviceCatalogUseCase } from './application/use-cases/list-system-device-catalog.use-case';
import { UpdateSystemDeviceModelUseCase } from './application/use-cases/update-system-device-model.use-case';
import { DEVICE_MODEL_CATALOG_REPOSITORY } from './domain/device-model-catalog.repository';
import { InMemoryDeviceModelCatalogRepository } from './infrastructure/persistence/in-memory-device-model-catalog.repository';
import { MikroDeviceModelCatalogRepository } from './infrastructure/persistence/mikro-device-model-catalog.repository';

export const deviceCatalogProviders: Provider[] = [
  InMemoryDeviceModelCatalogRepository,
  MikroDeviceModelCatalogRepository,
  {
    provide: DEVICE_MODEL_CATALOG_REPOSITORY,
    inject: [
      InMemoryDeviceModelCatalogRepository,
      MikroDeviceModelCatalogRepository,
      AppConfigService,
    ],
    useFactory: (
      inMemory: InMemoryDeviceModelCatalogRepository,
      mikro: MikroDeviceModelCatalogRepository,
      config: AppConfigService,
    ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
  },
  CreateSystemDeviceModelUseCase,
  DeleteSystemDeviceModelUseCase,
  GetSystemDeviceCatalogReferenceDataUseCase,
  ListSystemDeviceCatalogUseCase,
  UpdateSystemDeviceModelUseCase,
  ExportSystemDeviceCatalogUseCase,
];
