import { BadRequestException, Controller, Get, Inject, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { IsOptional, IsString } from "class-validator";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { normalizeRole, Role, Roles, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, type FleetRequestContext } from "./base.controller";
import { TenantScoped } from "./tenant-scoped.decorator";
import { OverviewUseCase } from "./contexts/fleet/reports/application/overview.use-case";
import { resolveOverviewScope } from "./contexts/fleet/reports/domain/overview-scope";
import { Portals, SignedIn } from "@shared/access";

export class OverviewQueryDto {
  @ApiPropertyOptional({ description: "ISO time, inclusive. Narrows the job total, the jobs list and recent activity" })
  @IsOptional() @IsString() from?: string;

  @ApiPropertyOptional({ description: "ISO time, exclusive" })
  @IsOptional() @IsString() to?: string;
}

function isoParam(value: string | undefined, field: string): Date | undefined {
  if (value === undefined) return undefined;
  const at = new Date(value);
  if (!value || Number.isNaN(at.getTime())) throw new BadRequestException({ message: `${field} must be an ISO date-time`, field });
  return at;
}

@ApiTags("Overview")
@ApiBearerAuth()
@Portals("tenant")
@SignedIn()
@Controller("overview")
@TenantScoped()
@UseGuards(RolesGuard)
export class OverviewController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(OverviewUseCase) private readonly overviewUseCase: OverviewUseCase,
  ) {
    super(auditLog, bus);
  }

  @Get()
  // Deliberately narrower than the operational dashboard: this surface is for
  // an organisation looking at its own fleet, not for platform or ops staff.
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR)
  @ApiOperation({
    summary: "Account overview",
    description:
      "Cards, live delivery map, eight most recent jobs, vehicles, drivers and alerts, active vehicles with their driver and route, ten most recent activity entries, recent chats, and fleet utilization by region. Enterprise admins see the whole tenant; an owner operator sees only its own vehicles, drivers and jobs.",
  })
  @ApiOkResponse({ description: "Overview returned" })
  @ApiForbiddenResponse({ description: "Caller is not an enterprise admin or owner operator" })
  async getOverview(@Query() query: OverviewQueryDto, @Req() req: FleetRequestContext) {
    const scope = resolveOverviewScope(req.user);
    const from = isoParam(query.from, "from");
    const to = isoParam(query.to, "to");
    if (from && to && from >= to) throw new BadRequestException({ message: "from must be before to", field: "from" });
    const individual = normalizeRole(req.user?.role) === Role.OWNER_OPERATOR;
    const data = await this.overviewUseCase.execute(scope, { from, to }, { individual });
    return { status: true, message: "success", data };
  }
}
