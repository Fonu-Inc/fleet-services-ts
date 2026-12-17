import type { Provider } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { SimRecurringChargeService } from './application/services/sim-recurring-charge.service';
import { SimCacheResyncService } from './application/services/sim-cache-resync.service';
import { SimUsageSnapshotService } from './application/services/sim-usage-snapshot.service';
import { SimDeviceActivitySyncService } from './application/services/sim-device-activity-sync.service';
import { RecordSimReadingsUseCase } from './application/use-cases/record-sim-readings.use-case';
import { ApproveSystemSimRequestUseCase } from './application/use-cases/approve-system-sim-request.use-case';
import { BulkSystemSimStatusUseCase } from './application/use-cases/bulk-system-sim-status.use-case';
import { CreateSystemSimUseCase } from './application/use-cases/create-system-sim.use-case';
import { DeleteSystemSimUseCase } from './application/use-cases/delete-system-sim.use-case';
import { DeleteTenantSimUseCase } from './application/use-cases/delete-tenant-sim.use-case';
import { ExportSystemSimBatchesUseCase } from './application/use-cases/export-system-sim-batches.use-case';
import { ExportSystemSimRequestsUseCase } from './application/use-cases/export-system-sim-requests.use-case';
import { ExportSystemSimsUseCase } from './application/use-cases/export-system-sims.use-case';
import { ExportTenantSimsUseCase } from './application/use-cases/export-tenant-sims.use-case';
import { GetSimImportTemplateUseCase } from './application/use-cases/get-sim-import-template.use-case';
import { GetSystemSimBatchDetailUseCase } from './application/use-cases/get-system-sim-batch-detail.use-case';
import { GetSystemSimBatchesSummaryUseCase } from './application/use-cases/get-system-sim-batches-summary.use-case';
import { GetSystemSimCarrierBreakdownUseCase } from './application/use-cases/get-system-sim-carrier-breakdown.use-case';
import { GetSystemSimDataUsageUseCase } from './application/use-cases/get-system-sim-data-usage.use-case';
import { GetSystemSimDetailUseCase } from './application/use-cases/get-system-sim-detail.use-case';
import { GetSystemSimImportTemplateUseCase } from './application/use-cases/get-system-sim-import-template.use-case';
import { GetSystemSimRequestsSummaryUseCase } from './application/use-cases/get-system-sim-requests-summary.use-case';
import { GetSystemSimSummaryUseCase } from './application/use-cases/get-system-sim-summary.use-case';
import { GetTenantSimRequestUseCase } from './application/use-cases/get-tenant-sim-request.use-case';
import { GetTenantSimUseCase } from './application/use-cases/get-tenant-sim.use-case';
import { ImportSimsCsvUseCase } from './application/use-cases/import-sims-csv.use-case';
import { ImportSystemSimsUseCase } from './application/use-cases/import-system-sims.use-case';
import { ImportTenantSimsCsvUseCase } from './application/use-cases/import-tenant-sims-csv.use-case';
import { ListSimsForAllocationUseCase } from './application/use-cases/list-sims-for-allocation.use-case';
import { ListSystemSimBatchesUseCase } from './application/use-cases/list-system-sim-batches.use-case';
import { ListSystemSimRequestsUseCase } from './application/use-cases/list-system-sim-requests.use-case';
import { ListSystemSimsUseCase } from './application/use-cases/list-system-sims.use-case';
import { ListTenantSimRequestsUseCase } from './application/use-cases/list-tenant-sim-requests.use-case';
import { ListTenantSimsUseCase } from './application/use-cases/list-tenant-sims.use-case';
import { ReactivateTenantSimUseCase } from './application/use-cases/reactivate-tenant-sim.use-case';
import { ReassignSystemSimUseCase } from './application/use-cases/reassign-system-sim.use-case';
import { RegisterSimsUseCase } from './application/use-cases/register-sims.use-case';
import { RegisterTenantSimUseCase } from './application/use-cases/register-tenant-sim.use-case';
import { RejectSystemSimRequestUseCase } from './application/use-cases/reject-system-sim-request.use-case';
import { RetrySystemSimBatchUseCase } from './application/use-cases/retry-system-sim-batch.use-case';
import { SubmitSimProvisioningRequestUseCase } from './application/use-cases/submit-sim-provisioning-request.use-case';
import { SubmitTenantSimRequestUseCase } from './application/use-cases/submit-tenant-sim-request.use-case';
import { SuspendSystemSimUseCase } from './application/use-cases/suspend-system-sim.use-case';
import { SuspendTenantSimUseCase } from './application/use-cases/suspend-tenant-sim.use-case';
import {
  ApplicationTelecomMasterUseCases,
  GetTelecomMasterRequestUseCase,
  ListTelecomMasterRequestsUseCase,
  ResolveTelecomMasterRequestUseCase,
  RetryTelecomMasterRequestUseCase,
  TenantTelecomMasterUseCases,
} from './application/use-cases/telecom-master.use-cases';
import { UnassignDeviceFromSimUseCase } from './application/use-cases/unassign-device-from-sim.use-case';
import { UpdateSystemSimUseCase } from './application/use-cases/update-system-sim.use-case';
import { UpdateTenantSimUseCase } from './application/use-cases/update-tenant-sim.use-case';
import { SIM_ACTIVATION_BATCH_REPOSITORY } from './domain/sim-activation-batch.repository';
import { SIM_CHANGED_EVENT_PUBLISHER } from './domain/sim-changed-event.publisher';
import { SIM_PROVISIONING_REQUEST_REPOSITORY } from './domain/sim-provisioning-request.repository';
import { SIM_USAGE_REPOSITORY } from './domain/sim-usage.repository';
import { SIM_REPOSITORY } from './domain/sim.repository';
import { TELECOM_MASTER_REPOSITORY } from './domain/telecom-master.repository';
import { EventBusSimChangedEventPublisher } from './infrastructure/messaging/eventbus-sim-changed-event.publisher';
import { SimDeviceInfoListener } from './infrastructure/messaging/sim-device-info.listener';
import { InMemorySimActivationBatchRepository } from './infrastructure/persistence/in-memory-sim-activation-batch.repository';
import { InMemorySimProvisioningRequestRepository } from './infrastructure/persistence/in-memory-sim-provisioning-request.repository';
import { InMemorySimUsageRepository } from './infrastructure/persistence/in-memory-sim-usage.repository';
import { InMemorySimRepository } from './infrastructure/persistence/in-memory-sim.repository';
import { InMemoryTelecomMasterRepository } from './infrastructure/persistence/in-memory-telecom-master.repository';
import { MikroSimActivationBatchRepository } from './infrastructure/persistence/mikro-sim-activation-batch.repository';
import { MikroSimProvisioningRequestRepository } from './infrastructure/persistence/mikro-sim-provisioning-request.repository';
import { MikroSimUsageRepository } from './infrastructure/persistence/mikro-sim-usage.repository';
import { MikroSimRepository } from './infrastructure/persistence/mikro-sim.repository';
import { MikroTelecomMasterRepository } from './infrastructure/persistence/mikro-telecom-master.repository';

export const simsProviders: Provider[] = [
  InMemorySimRepository,
  MikroSimRepository,
  {
    provide: SIM_REPOSITORY,
    inject: [InMemorySimRepository, MikroSimRepository, AppConfigService],
    useFactory: (
      inMemory: InMemorySimRepository,
      mikro: MikroSimRepository,
      config: AppConfigService,
    ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
  },
  InMemorySimProvisioningRequestRepository,
  MikroSimProvisioningRequestRepository,
  {
    provide: SIM_PROVISIONING_REQUEST_REPOSITORY,
    inject: [
      InMemorySimProvisioningRequestRepository,
      MikroSimProvisioningRequestRepository,
      AppConfigService,
    ],
    useFactory: (
      inMemory: InMemorySimProvisioningRequestRepository,
      mikro: MikroSimProvisioningRequestRepository,
      config: AppConfigService,
    ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
  },
  InMemorySimActivationBatchRepository,
  MikroSimActivationBatchRepository,
  {
    provide: SIM_ACTIVATION_BATCH_REPOSITORY,
    inject: [
      InMemorySimActivationBatchRepository,
      MikroSimActivationBatchRepository,
      AppConfigService,
    ],
    useFactory: (
      inMemory: InMemorySimActivationBatchRepository,
      mikro: MikroSimActivationBatchRepository,
      config: AppConfigService,
    ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
  },
  SimRecurringChargeService,
  SimCacheResyncService,
  GetSystemSimDataUsageUseCase,
  SimUsageSnapshotService,
  SimDeviceActivitySyncService,
  RecordSimReadingsUseCase,
  InMemorySimUsageRepository,
  MikroSimUsageRepository,
  {
    provide: SIM_USAGE_REPOSITORY,
    inject: [InMemorySimUsageRepository, MikroSimUsageRepository, AppConfigService],
    useFactory: (
      inMemory: InMemorySimUsageRepository,
      mikro: MikroSimUsageRepository,
      config: AppConfigService,
    ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
  },
  ExportSystemSimsUseCase,
  GetSystemSimSummaryUseCase,
  GetSystemSimCarrierBreakdownUseCase,
  ListSystemSimBatchesUseCase,
  ListSystemSimRequestsUseCase,
  ListSystemSimsUseCase,
  GetSystemSimDetailUseCase,
  UpdateSystemSimUseCase,
  ReassignSystemSimUseCase,
  SuspendSystemSimUseCase,
  CreateSystemSimUseCase,
  ImportSystemSimsUseCase,
  DeleteSystemSimUseCase,
  BulkSystemSimStatusUseCase,
  GetSystemSimImportTemplateUseCase,
  GetSystemSimRequestsSummaryUseCase,
  ExportSystemSimRequestsUseCase,
  ApproveSystemSimRequestUseCase,
  RejectSystemSimRequestUseCase,
  GetSystemSimBatchesSummaryUseCase,
  GetSystemSimBatchDetailUseCase,
  ExportSystemSimBatchesUseCase,
  RetrySystemSimBatchUseCase,
  RegisterSimsUseCase,
  ImportSimsCsvUseCase,
  SubmitSimProvisioningRequestUseCase,
  SimDeviceInfoListener,
  EventBusSimChangedEventPublisher,
  { provide: SIM_CHANGED_EVENT_PUBLISHER, useExisting: EventBusSimChangedEventPublisher },
  InMemoryTelecomMasterRepository,
  MikroTelecomMasterRepository,
  {
    provide: TELECOM_MASTER_REPOSITORY,
    inject: [InMemoryTelecomMasterRepository, MikroTelecomMasterRepository, AppConfigService],
    useFactory: (inMemory: InMemoryTelecomMasterRepository, mikro: MikroTelecomMasterRepository, config: AppConfigService) =>
      config.persistence.backend === 'in-memory' ? inMemory : mikro,
  },
  ListTelecomMasterRequestsUseCase,
  GetTelecomMasterRequestUseCase,
  RetryTelecomMasterRequestUseCase,
  ResolveTelecomMasterRequestUseCase,
  TenantTelecomMasterUseCases,
  ApplicationTelecomMasterUseCases,
  ListTenantSimsUseCase,
  GetTenantSimUseCase,
  RegisterTenantSimUseCase,
  UpdateTenantSimUseCase,
  SuspendTenantSimUseCase,
  ReactivateTenantSimUseCase,
  UnassignDeviceFromSimUseCase,
  DeleteTenantSimUseCase,
  ExportTenantSimsUseCase,
  GetSimImportTemplateUseCase,
  ImportTenantSimsCsvUseCase,
  ListTenantSimRequestsUseCase,
  GetTenantSimRequestUseCase,
  SubmitTenantSimRequestUseCase,
  ListSimsForAllocationUseCase,
];
