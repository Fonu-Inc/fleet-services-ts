import { Controller, Inject, Optional, UseGuards } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { RolesGuard, SkipTenantScope } from "@shared/rbac";
import { BaseFleetController } from "./base.controller";
import { TenantHoldUseCases } from "./contexts/fleet/tenant-hold/application/tenant-hold.use-cases";
import { AuditLogService } from "./audit-log.service";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import {
  DRIVER_REPOSITORY,
  type DriverRepository,
} from "./contexts/fleet/drivers/domain/repositories/driver.repository";
import {
  DEVICE_REPOSITORY,
  ReinstateDeviceUseCase,
  DecommissionDeviceUseCase,
  DeviceIdentityDirectory,
  ImportPlatformStockUseCase,
  StockOfferHoldUseCases,
  DeviceCountsUseCases,
  SuspendDeviceUseCase,
} from "./contexts/fleet/devices";
import {
  RequeueTraccarRegistrationsUseCase,
} from "./contexts/fleet/devices/application/use-cases/requeue-traccar-registrations.use-case";
import type { DeviceRepository } from "./contexts/fleet/devices/domain/repositories/device.repository";
import { DEVICE_CATALOG_PORT, type DeviceCatalogPort } from "./contexts/fleet/devices/domain/ports/device-catalog.port";
import {
  PlatformSetupRequestStatusUseCases,
} from "./contexts/fleet/device-setup-requests/application/use-cases/platform-setup-request-status.use-cases";
import {
  InstallationHandoverUseCases,
} from "./contexts/fleet/devices/application/use-cases/installation-handover.use-cases";
import { AccessClient, Portals, OnResource } from "@shared/access";
import { ALERT_REPOSITORY, type AlertRepository } from "./contexts/fleet/alerts/domain/alert.repository";
import { AppConfigService } from "@shared/config";

/**
 * Facts about a tenant's fleet that another service needs to make a decision.
 *
 * Hidden from the public documentation: no browser calls it. Auth asks here
 * rather than reading fleet's tables, so the two services keep one answer to
 * "how many vehicles does this tenant have".
 *
 * The route groups extend this class and inherit its decorators and constructor,
 * so every internal route keeps the same guards, scope and dependencies.
 */
@ApiExcludeController()
@Portals("service")
@OnResource("tenant.vehicles")
@SkipTenantScope()
@Controller("internal")
@UseGuards(RolesGuard)
export abstract class InternalFleetControllerBase extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(VEHICLE_REPOSITORY) protected readonly vehicles: VehicleRepository,
    @Inject(DRIVER_REPOSITORY) protected readonly drivers: DriverRepository,
    @Inject(DEVICE_REPOSITORY) protected readonly devices: DeviceRepository,
    @Inject(SuspendDeviceUseCase) protected readonly suspendDeviceUseCase: SuspendDeviceUseCase,
    @Inject(ReinstateDeviceUseCase) protected readonly reinstateDeviceUseCase: ReinstateDeviceUseCase,
    @Inject(DEVICE_CATALOG_PORT) protected readonly catalog: DeviceCatalogPort,
    @Inject(InstallationHandoverUseCases) protected readonly handover: InstallationHandoverUseCases,
    @Inject(DecommissionDeviceUseCase) protected readonly decommissionDeviceUseCase: DecommissionDeviceUseCase,
    @Inject(TenantHoldUseCases) protected readonly tenantHolds: TenantHoldUseCases,
    @Inject(AppConfigService) protected readonly config: AppConfigService,
    @Inject(DeviceIdentityDirectory) protected readonly identities: DeviceIdentityDirectory,
    @Optional() @Inject(AccessClient) protected readonly access?: AccessClient,
    @Optional() @Inject(ImportPlatformStockUseCase) protected readonly importPlatformStock?: ImportPlatformStockUseCase,
    @Optional() @Inject(RequeueTraccarRegistrationsUseCase) protected readonly requeueRegistrations?: RequeueTraccarRegistrationsUseCase,
    @Optional() @Inject(StockOfferHoldUseCases) protected readonly stockOffers?: StockOfferHoldUseCases,
    @Optional() @Inject(DeviceCountsUseCases) protected readonly deviceCounts?: DeviceCountsUseCases,
    @Optional() @Inject(PlatformSetupRequestStatusUseCases) protected readonly setupRequests?: PlatformSetupRequestStatusUseCases,
    @Optional() @Inject(ALERT_REPOSITORY) protected readonly alerts?: AlertRepository,
  ) {
    super(auditLog, bus);
  }
}
