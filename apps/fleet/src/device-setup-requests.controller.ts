import {
  Body,
  Param,
  Inject,
  Get,
  Req,
  Patch,
  Controller,
  UseGuards,
  Post,
  Query,
  NotFoundException,
} from "@nestjs/common";
import {
  ApiCreatedResponse,
  ApiOperation,
  ApiQuery,
  ApiOkResponse,
  ApiTags,
} from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Roles, Role, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, FleetRequestContext } from "./base.controller";
import {
  GetDeviceSetupRequestUseCase,
  ListDeviceSetupRequestsUseCase,
  CreateDeviceSetupRequestUseCase,
  UpdateDeviceSetupRequestStatusUseCase,
} from "./contexts/fleet/device-setup-requests";
import {
  DEVICE_SETUP_REQUEST_STATUSES,
  TRACKER_TYPE_OPTIONS,
} from "./contexts/fleet/device-setup-requests/domain/entities/device-setup-request.entity";
import { UpdateDeviceSetupRequestStatusDto, CreateDeviceSetupRequestDto, DeviceSetupRequestListQueryDto, ReviewDeviceSetupStockDto } from "./dto/device-setup-request.dto";
import { DeviceSetupRequestListResponse, DeviceSetupRequestResponse } from "./dto/fleet.schema";
import { TenantScoped } from "./tenant-scoped.decorator";
import { Portals, OnResource, Requires } from "@shared/access";
import { paginate } from "@shared/pagination";
import { OnboardingSettledGuard } from "./onboarding-settled.guard";

@ApiTags("Device Setup Requests")
@Portals("tenant")
@OnResource("tenant.devices")
@Controller("device-setup-requests")
@TenantScoped()
@UseGuards(RolesGuard)
export class DeviceSetupRequestsController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(CreateDeviceSetupRequestUseCase) private readonly createDeviceSetupRequestUseCase: CreateDeviceSetupRequestUseCase,
    @Inject(ListDeviceSetupRequestsUseCase) private readonly listDeviceSetupRequestsUseCase: ListDeviceSetupRequestsUseCase,
    @Inject(GetDeviceSetupRequestUseCase) private readonly getDeviceSetupRequestUseCase: GetDeviceSetupRequestUseCase,
    @Inject(UpdateDeviceSetupRequestStatusUseCase) private readonly updateDeviceSetupRequestStatusUseCase: UpdateDeviceSetupRequestStatusUseCase,
  ) {
    super(auditLog, bus);
  }

  @Requires("tenant.devices.read")
  @UseGuards(OnboardingSettledGuard)
  @Post("review-stock")
  @ApiOperation({ summary: "Review available devices and compatible alternatives before submitting a request" })
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  async reviewDeviceSetupStock(@Body() input: ReviewDeviceSetupStockDto) {
    const data = await this.createDeviceSetupRequestUseCase.review(input.modelId, input.quantity, input.useCase, input.selections);
    return { status: true, message: "success", data };
  }

  // Asking Fonu for devices changes none the tenant already has.
  @Requires("tenant.devices.read")
  @UseGuards(OnboardingSettledGuard)
  @Post()
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({
    summary: "Request device setup",
    description: "Submits a reviewed device request with the inventory review fingerprint and a pickup point. Returns a DVR-NNNNNN reference and starts under_review without placing a hold or collecting payment.",
  })
  @ApiCreatedResponse({ type: DeviceSetupRequestResponse })
  async createDeviceSetupRequest(
    @Body() payload: CreateDeviceSetupRequestDto,
    @Req() req: FleetRequestContext,
  ): Promise<DeviceSetupRequestResponse> {
    const created = await this.runFleetUseCase(() =>
      this.createDeviceSetupRequestUseCase.execute({
        ...payload,
        ...requester(payload, req),
        tenantId: this.tenantIdFromRequest(req),
      }),
    );
    await this.recordActivity(req, {
      entityType: "device_setup_request",
      entityId: created.id,
      action: "device_setup_request.created",
      summary: "Device setup requested",
      metadata: { referenceNumber: created.referenceNumber },
    });
    return created as unknown as DeviceSetupRequestResponse;
  }

  @Get()
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({
    summary: "List device setup requests",
    description: "Lists submitted device setup requests with their provisioning status timeline (My Device Requests).",
  })
  @ApiQuery({ name: "query", required: false, type: String, description: "Matches reference number, manufacturer, model, use case, status or vehicle" })
  @ApiQuery({ name: "status", required: false, enum: DEVICE_SETUP_REQUEST_STATUSES })
  @ApiOkResponse({ type: DeviceSetupRequestListResponse })
  async listDeviceSetupRequests(
    @Query() query: DeviceSetupRequestListQueryDto,
    @Req() req: FleetRequestContext,
  ): Promise<DeviceSetupRequestListResponse> {
    const all = await this.listDeviceSetupRequestsUseCase.execute({
      query: query.query,
      status: query.status,
      tenantId: this.tenantIdFromRequest(req),
    });
    const ownerId = this.ownerOperatorIdFromRequest(req);
    const requests = ownerId ? all.filter((request) => request.requestedByUserId === ownerId) : all;
    const { items, meta } = paginate(requests, query);
    return { status: true, message: "success", data: items, meta } as unknown as DeviceSetupRequestListResponse;
  }

  @Get("tracker-types")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({
    summary: "Tracker types",
    description: "Options for the Tracker Type dropdown on Request Device Setup, with the wording to show.",
  })
  @ApiOkResponse({ description: "Tracker type options" })
  async listTrackerTypes() {
    return {
      status: true,
      message: "success",
      data: { trackerTypes: TRACKER_TYPE_OPTIONS.map((option) => ({ ...option })) },
    };
  }

  @Get(":id")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({ summary: "Get device setup request" })
  @ApiOkResponse({ type: DeviceSetupRequestResponse })
  async getDeviceSetupRequest(
    @Param("id") id: string,
    @Req() req: FleetRequestContext,
  ): Promise<DeviceSetupRequestResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    return this.runFleetUseCase(async () => {
      await this.assertOwnRequest(id, tenantId, req);
      return this.getDeviceSetupRequestUseCase.execute(id, tenantId);
    }) as unknown as Promise<DeviceSetupRequestResponse>;
  }

  @Patch(":id/status")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({
    summary: "Advance device setup request",
    description: "Moves a request along its lifecycle (under_review → awaiting_payment → ready_for_installation → installation_in_progress → completed, or cancelled). awaiting_payment, ready_for_installation and rejected are the platform's to set and are refused here.",
  })
  @ApiOkResponse({ type: DeviceSetupRequestResponse })
  async updateDeviceSetupRequestStatus(
    @Param("id") id: string,
    @Body() payload: UpdateDeviceSetupRequestStatusDto,
    @Req() req: FleetRequestContext,
  ): Promise<DeviceSetupRequestResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const result = await this.runFleetUseCase(async () => {
      await this.assertOwnRequest(id, tenantId, req);
      return this.updateDeviceSetupRequestStatusUseCase.execute({ id, status: payload.status, note: payload.note, tenantId });
    }) as unknown as DeviceSetupRequestResponse;
    await this.recordActivity(req, {
      entityType: "device_setup_request",
      entityId: id,
      action: "device_setup_request.status_changed",
      summary: `Setup request ${payload.status}`,
      metadata: { status: payload.status },
    });
    return result;
  }

  /** A guest owner operator reaches only the setup requests they made; anyone else's reads as not found. */
  private async assertOwnRequest(id: string, tenantId: string, req: FleetRequestContext): Promise<void> {
    const ownerId = this.ownerOperatorIdFromRequest(req);
    if (!ownerId) return;
    const request = await this.getDeviceSetupRequestUseCase.execute(id, tenantId);
    if (request.requestedByUserId !== ownerId) throw new NotFoundException("Device setup request not found");
  }
}

/** The signed-in person asking; a service acting for a tenant is nobody's email. */
function requester(payload: CreateDeviceSetupRequestDto, req: FleetRequestContext) {
  const person = req.user?.service ? undefined : req.user;
  return {
    requestedByUserId: person?.userId ?? null,
    requestingEmail: payload.stockFingerprint ? person?.email ?? null : payload.requestingEmail?.trim() || person?.email || null,
  };
}
