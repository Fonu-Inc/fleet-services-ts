import { Body, Controller, Get, Inject, NotFoundException, Put, Req, UseGuards } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Roles, Role, RolesGuard } from "@shared/rbac";
import { OnResource, Portals } from "@shared/access";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, FleetRequestContext } from "./base.controller";
import { FuelMonitoringSettingsResponse } from "./dto/fleet.schema";
import { UpdateFuelMonitoringSettingsDto } from "./dto/fuel-monitoring-settings.dto";
import { FuelMonitorService } from "./fuel-monitor.service";
import {
  FUEL_MONITORING_REPOSITORY,
  type FuelMonitoringRepository,
  type FuelMonitoringSettings,
} from "./fuel-monitoring.repository";
import { TenantScoped } from "./tenant-scoped.decorator";

@ApiTags("Fuel")
@Portals("tenant")
@OnResource("tenant.fuel")
@Controller()
@TenantScoped()
@UseGuards(RolesGuard)
export class FuelMonitoringSettingsController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(FUEL_MONITORING_REPOSITORY) private readonly repository: FuelMonitoringRepository,
    @Inject(FuelMonitorService) private readonly monitor: FuelMonitorService,
  ) {
    super(auditLog, bus);
  }

  @Get("settings/fuel-monitoring")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Get fuel-drop alert settings", description: "Defaults are returned when the tenant has saved none." })
  @ApiOkResponse({ type: FuelMonitoringSettingsResponse })
  async get(@Req() req: FleetRequestContext): Promise<FuelMonitoringSettingsResponse> {
    return { status: true, message: "success", data: await this.monitor.settings(this.tenantIdFromRequest(req)) };
  }

  @Put("settings/fuel-monitoring")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR)
  @ApiOperation({ summary: "Save fuel-drop alert settings" })
  @ApiOkResponse({ type: FuelMonitoringSettingsResponse })
  async save(@Body() body: UpdateFuelMonitoringSettingsDto, @Req() req: FleetRequestContext): Promise<FuelMonitoringSettingsResponse> {
    // Account-wide, so a limited owner operator inside someone else's organisation may not change it.
    if (this.ownerOperatorIdFromRequest(req)) throw new NotFoundException("Fuel monitoring settings not found");
    const tenantId = this.tenantIdFromRequest(req);
    const settings: FuelMonitoringSettings = {
      fuelAnomalyAlertsEnabled: body.fuelAnomalyAlertsEnabled,
      fuelDropThresholdPercent: body.fuelDropThresholdPercent,
    };
    await this.repository.save(tenantId, settings, req.user?.userId ?? "system");
    this.monitor.forget(tenantId);
    await this.recordActivity(req, {
      entityType: "vehicle",
      entityId: tenantId,
      action: "fuel.monitoring_settings_saved",
      summary: settings.fuelAnomalyAlertsEnabled
        ? `Fuel drop alerts on at ${settings.fuelDropThresholdPercent}%`
        : "Fuel drop alerts off",
      metadata: { ...settings },
    });
    return { status: true, message: "Settings saved", data: settings };
  }
}
