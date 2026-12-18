import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Portals, OnAnyResource } from "@shared/access";
import { Role, Roles, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, type FleetRequestContext } from "./base.controller";
import { DRIVER_REPOSITORY, type DriverRepository } from "./contexts/fleet/drivers/domain/repositories/driver.repository";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { MessageResponse } from "./dto/fleet.schema";
import {
  CreateViolationRuleDto,
  SetViolationStatusDto,
  UpdateViolationRuleDto,
  ViolationResponse,
  ViolationRuleListResponse,
  ViolationRuleResponse,
  ViolationSummaryQueryDto,
  ViolationSummaryResponse,
} from "./dto/violation.dto";
import { TenantScoped } from "./tenant-scoped.decorator";
import {
  RULE_ENTITIES,
  VIOLATION_SEVERITIES,
  VIOLATION_TYPES,
  ViolationRuleInputError,
  type RuleEntity,
  type ViolationSeverity,
  type ViolationStatus,
  type ViolationType,
} from "./violations.domain";
import { ViolationNotFoundError, ViolationRuleNotFoundError, ViolationsService, type Owned } from "./violations.service";
import { on, rethrowAs } from "@shared/errors";

const violationRules = [
  on(ViolationRuleNotFoundError, (error) => new NotFoundException(error.message)),
  on(ViolationNotFoundError, (error) => new NotFoundException(error.message)),
  on(ViolationRuleInputError, (error) => new BadRequestException({ message: error.message, field: error.field })),
];

function isoParam(value: string, field: string): Date {
  const at = new Date(value);
  if (!value || Number.isNaN(at.getTime())) throw new BadRequestException({ message: `${field} must be an ISO date-time`, field });
  return at;
}

function entityParam(value: unknown, required: true): RuleEntity;
function entityParam(value: unknown, required: false): RuleEntity | undefined;
function entityParam(value: unknown, required: boolean): RuleEntity | undefined {
  if (value === undefined && !required) return undefined;
  if (typeof value === "string" && (RULE_ENTITIES as readonly string[]).includes(value)) return value as RuleEntity;
  throw new BadRequestException({ message: "entity must be drivers or vehicles", field: "entity" });
}

/**
 * Violation rules on the drivers and vehicles Violations pages (TD-23). Rules
 * belong to the whole account, so an owner operator inside someone else's
 * organisation can read them but not change them.
 */
@ApiTags("Violations")
@Portals("tenant")
@OnAnyResource("tenant.drivers", "tenant.vehicles")
@Controller("violation-rules")
@TenantScoped()
@UseGuards(RolesGuard)
export class ViolationRulesController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(ViolationsService) private readonly violations: ViolationsService,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicleRepository: VehicleRepository,
    @Inject(DRIVER_REPOSITORY) private readonly driverRepository: DriverRepository,
  ) {
    super(auditLog, bus);
  }

  private assertMayManage(req: FleetRequestContext): void {
    if (this.ownerOperatorIdFromRequest(req)) throw new NotFoundException("Violation rule not found");
  }

  @Get()
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.DISPATCHER, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "List violation rules, newest first, with how many violations each has raised" })
  @ApiQuery({ name: "entity", required: false, enum: RULE_ENTITIES })
  @ApiOkResponse({ type: ViolationRuleListResponse })
  async list(@Query("entity") entity: string | undefined, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const vehicles = await this.ownedVehicleIdsFor(this.vehicleRepository, tenantId, req);
    const drivers = vehicles ? await this.ownedDriverIdsFor(this.vehicleRepository, this.driverRepository, tenantId, req) : null;
    const owned = vehicles ? { vehicles, drivers: drivers ?? new Set<string>() } : null;
    const data = await this.violations.listRules(tenantId, entityParam(entity, false), owned);
    return { status: true, message: "success", data };
  }

  @Post()
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Create a violation rule" })
  @ApiCreatedResponse({ type: ViolationRuleResponse })
  async create(@Body() body: CreateViolationRuleDto, @Req() req: FleetRequestContext) {
    this.assertMayManage(req);
    return rethrowAs(async () => {
      return { status: true, message: "Violation rule created", data: await this.violations.createRule(this.tenantIdFromRequest(req), body) };
    }, violationRules);
  }

  @Patch(":id")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Change a violation rule, including switching it on or off" })
  @ApiOkResponse({ type: ViolationRuleResponse })
  async update(@Param("id") id: string, @Body() body: UpdateViolationRuleDto, @Req() req: FleetRequestContext) {
    this.assertMayManage(req);
    return rethrowAs(async () => {
      return { status: true, message: "Violation rule updated", data: await this.violations.updateRule(this.tenantIdFromRequest(req), id, body) };
    }, violationRules);
  }

  @Delete(":id")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Delete a violation rule; the violations it raised stay" })
  @ApiOkResponse({ type: MessageResponse })
  async remove(@Param("id") id: string, @Req() req: FleetRequestContext) {
    this.assertMayManage(req);
    return rethrowAs(async () => {
      await this.violations.deleteRule(this.tenantIdFromRequest(req), id);
      return { status: true, message: "Violation rule deleted" };
    }, violationRules);
  }
}

/** Violations raised by the rules, as the drivers and vehicles Violations pages show them. */
@ApiTags("Violations")
@Portals("tenant")
@OnAnyResource("tenant.drivers", "tenant.vehicles")
@Controller("violations")
@TenantScoped()
@UseGuards(RolesGuard)
export class ViolationsController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(ViolationsService) private readonly violations: ViolationsService,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicleRepository: VehicleRepository,
    @Inject(DRIVER_REPOSITORY) private readonly driverRepository: DriverRepository,
  ) {
    super(auditLog, bus);
  }

  private async owned(tenantId: string, req: FleetRequestContext): Promise<Owned> {
    const vehicles = await this.ownedVehicleIdsFor(this.vehicleRepository, tenantId, req);
    if (!vehicles) return null;
    const drivers = await this.ownedDriverIdsFor(this.vehicleRepository, this.driverRepository, tenantId, req);
    return { vehicles, drivers: drivers ?? new Set() };
  }

  @Get()
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.DISPATCHER, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Violations in a period, with per-driver (or per-vehicle) totals, quota use and repeat offenders" })
  @ApiOkResponse({ type: ViolationSummaryResponse })
  async summary(@Query() q: ViolationSummaryQueryDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    if (q.entity === undefined && !q.vehicle_id && !q.driver_id) entityParam(q.entity, true);
    const entity = entityParam(q.entity, false);
    let from: Date | undefined;
    let to: Date | undefined;
    if (q.from !== undefined || q.to !== undefined) {
      from = q.from === undefined ? undefined : isoParam(q.from, "from");
      to = q.to === undefined ? undefined : isoParam(q.to, "to");
      if (from && to && from >= to) throw new BadRequestException({ message: "from must be before to", field: "from" });
    } else {
      const days = q.period_days === undefined ? 30 : Number(q.period_days);
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        throw new BadRequestException({ message: "period_days must be a whole number from 1 to 365", field: "period_days" });
      }
      from = new Date(Date.now() - days * 86_400_000);
    }
    const page = q.page === undefined ? 1 : Number(q.page);
    const limit = q.limit === undefined ? 500 : Number(q.limit);
    if (!Number.isInteger(page) || page < 1) throw new BadRequestException({ message: "page must be a whole number from 1", field: "page" });
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new BadRequestException({ message: "limit must be a whole number from 1 to 500", field: "limit" });
    }
    if (q.severity !== undefined && !(VIOLATION_SEVERITIES as readonly string[]).includes(q.severity)) {
      throw new BadRequestException({ message: `severity must be one of ${VIOLATION_SEVERITIES.join(", ")}`, field: "severity" });
    }
    if (q.type !== undefined && !(VIOLATION_TYPES as readonly string[]).includes(q.type)) {
      throw new BadRequestException({ message: `type must be one of ${VIOLATION_TYPES.join(", ")}`, field: "type" });
    }
    const data = await this.violations.summary(
      tenantId,
      {
        entity,
        from,
        to,
        vehicleId: q.vehicle_id || undefined,
        driverId: q.driver_id || undefined,
        severity: q.severity as ViolationSeverity | undefined,
        type: q.type as ViolationType | undefined,
        search: q.search?.slice(0, 100),
        page,
        limit,
      },
      await this.owned(tenantId, req),
    );
    return { status: true, message: "success", data };
  }

  @Patch(":id/status")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Mark a violation open, under review or resolved" })
  @ApiOkResponse({ type: ViolationResponse })
  async setStatus(@Param("id") id: string, @Body() body: SetViolationStatusDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    return rethrowAs(async () => {
      const data = await this.violations.setStatus(tenantId, id, body.status as ViolationStatus, await this.owned(tenantId, req));
      return { status: true, message: "Violation updated", data };
    }, violationRules);
  }
}
