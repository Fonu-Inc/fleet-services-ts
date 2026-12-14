import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  Body,
  Res,
  Inject,
  Get,
  Req,
  Controller,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  Post,
  Query,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOperation,
  ApiQuery,
  ApiOkResponse,
  ApiTags,
} from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { MAX_DOCUMENT_UPLOAD_BYTES, uploadLimits } from "@shared/http";
import { RequireIdempotency, Roles, Role, IdempotencyGuard, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, FleetRequestContext, type DownloadResponse } from "./base.controller";
import {
  DeviceCatalogLookupUseCase,
  DeviceFilterOptionsUseCase,
  DeviceInventorySummaryUseCase,
  BulkImportDevicesUseCase,
  CreateDeviceUseCase,
  ListDevicesUseCase,
  DEVICE_STATUS_FILTERS,
} from "./contexts/fleet/devices";
import {
  buildDeviceCsvExport,
  buildDeviceCsvTemplate,
  DEVICE_CSV_COLUMNS,
  parseDeviceCsv,
  type DeviceCsvRow,
} from "./contexts/fleet/devices/domain/device-csv";
import {
  DeviceFiltersResponse,
  DeviceListResponse,
  DeviceSummaryResponse,
  BulkDeviceImportResponse,
  DeviceResponse,
} from "./dto/fleet.schema";
import { DeviceListQueryDto, CreateDeviceDto } from "./dto/vehicle.dto";
import { TenantScoped } from "./tenant-scoped.decorator";
import { Portals, OnResource } from "@shared/access";
import { DEFAULT_PAGE_SIZE, paginate } from "@shared/pagination";
import { OnboardingSettledGuard } from "./onboarding-settled.guard";
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { parseUploadedCsv } from "./fleet-error-rules";

@ApiTags("Devices")
@Portals("tenant")
@OnResource("tenant.devices")
@Controller("devices")
@TenantScoped()
@UseGuards(RolesGuard)
export class DevicesController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(ListDevicesUseCase) private readonly listDevicesUseCase: ListDevicesUseCase,
    @Inject(CreateDeviceUseCase) private readonly createDeviceUseCase: CreateDeviceUseCase,
    @Inject(BulkImportDevicesUseCase) private readonly bulkImportDevicesUseCase: BulkImportDevicesUseCase,
    @Inject(DeviceInventorySummaryUseCase) private readonly deviceInventorySummaryUseCase: DeviceInventorySummaryUseCase,
    @Inject(DeviceFilterOptionsUseCase) private readonly deviceFilterOptionsUseCase: DeviceFilterOptionsUseCase,
    @Inject(DeviceCatalogLookupUseCase) private readonly deviceCatalogLookupUseCase: DeviceCatalogLookupUseCase,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
  ) {
    super(auditLog, bus);
  }

  @Get()
  @Roles(
    Role.ENTERPRISE_ADMIN,
    Role.OWNER_OPERATOR,
    Role.OPERATIONS_MANAGER,
    Role.DISPATCHER,
    Role.FINANCE_VIEWER,
  )
  @ApiOperation({
    summary: "List devices",
    description: "Lists standalone GPS/IoT devices for the fleet admin Devices inventory page.",
  })
  @ApiQuery({ name: "query", required: false, type: String })
  @ApiQuery({ name: "manufacturer", required: false, type: String, description: "One manufacturer, or several comma-separated." })
  @ApiQuery({
    name: "status",
    required: false,
    enum: DEVICE_STATUS_FILTERS,
    description: "online / offline read the heartbeat (TRACKING_STATUS_TIMEOUT_SECONDS); suspended is the lifecycle state.",
  })
  @ApiQuery({ name: "lifecycleStatus", required: false, enum: ["registered", "config_pending", "configured", "verified_online", "assignable", "assigned", "faulty", "decommissioned"] })
  @ApiQuery({ name: "assigned", required: false, enum: ["true", "false"] })
  @ApiQuery({ name: "lastSeenBucket", required: false, type: String, description: "One of 5min, 1hr, 24hr, 7day, never, or several comma-separated." })
  @ApiOkResponse({ type: DeviceListResponse })
  async listDevices(@Query() query: DeviceListQueryDto, @Req() req: FleetRequestContext): Promise<DeviceListResponse> {
    const filters = await this.listFilters(query, req);
    if (!filters.statusFilter && !filters.query?.trim()) {
      const page = query.page ?? 1;
      const limit = query.limit ?? DEFAULT_PAGE_SIZE;
      const { items, total } = await this.listDevicesUseCase.executePage(filters, (page - 1) * limit, limit);
      const meta = { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) };
      return { status: true, message: "success", data: items, meta } as unknown as DeviceListResponse;
    }
    const devices = await this.listDevicesUseCase.execute(filters);
    const { items, meta } = paginate(devices, query);
    return { status: true, message: "success", data: items, meta } as unknown as DeviceListResponse;
  }

  @Get("summary")
  @Roles(
    Role.ENTERPRISE_ADMIN,
    Role.OWNER_OPERATOR,
    Role.OPERATIONS_MANAGER,
    Role.DISPATCHER,
    Role.FINANCE_VIEWER,
  )
  @ApiOperation({
    summary: "Device status cards",
    description:
      "Counts behind the My Devices cards, plus the plan allowance bar. online, offline, suspended and decommissioned partition total.",
  })
  @ApiOkResponse({ type: DeviceSummaryResponse })
  async deviceSummary(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.deviceInventorySummaryUseCase.execute(tenantId, await this.ownedVehicleList(tenantId, req));
    return { status: true, message: "success", data };
  }

  @Get("filters")
  @Roles(
    Role.ENTERPRISE_ADMIN,
    Role.OWNER_OPERATOR,
    Role.OPERATIONS_MANAGER,
    Role.DISPATCHER,
    Role.FINANCE_VIEWER,
  )
  @ApiOperation({
    summary: "Device filter options",
    description: "Statuses, manufacturers and last-seen buckets for the filter panel.",
  })
  @ApiOkResponse({ type: DeviceFiltersResponse })
  async deviceFilters(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.deviceFilterOptionsUseCase.execute(tenantId, await this.ownedVehicleList(tenantId, req));
    return { status: true, message: "success", data };
  }

  @Get("catalog/manufacturers")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({
    summary: "Supported manufacturers",
    description:
      "Manufacturers with at least one supported model in the platform device catalog, for the Add Device and Request Device modals. " +
      "No built-in defaults are added: a manufacturer without a catalogued model has no protocol to configure a device with.",
  })
  @ApiOkResponse({ description: "Manufacturer names" })
  async listCatalogManufacturers() {
    const data = await this.deviceCatalogLookupUseCase.manufacturers();
    return { status: true, message: "success", data };
  }

  @Get("catalog/models")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({
    summary: "Supported models",
    description: "Models for one manufacturer, or the whole catalog when no manufacturer is given.",
  })
  @ApiQuery({ name: "manufacturer", required: false, type: String })
  @ApiOkResponse({ description: "Catalog models" })
  async listCatalogModels(@Query("manufacturer") manufacturer?: string) {
    const data = await this.deviceCatalogLookupUseCase.models(manufacturer);
    return { status: true, message: "success", data };
  }

  @Get("export")
  @Roles(
    Role.ENTERPRISE_ADMIN,
    Role.OWNER_OPERATOR,
    Role.OPERATIONS_MANAGER,
    Role.DISPATCHER,
    Role.FINANCE_VIEWER,
  )
  @ApiOperation({
    summary: "Export devices as CSV",
    description: "Same columns as the bulk import template, so an export can be edited and imported back.",
  })
  @ApiOkResponse({ description: "CSV file", content: { "text/csv": {} } })
  async exportDevices(
    @Query() query: DeviceListQueryDto,
    @Req() req: FleetRequestContext,
    @Res({ passthrough: false }) res: DownloadResponse,
  ) {
    const devices = (await this.listDevicesUseCase.execute(
      await this.listFilters(query, req),
    )) as unknown as Array<Record<string, unknown>>;

    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=devices.csv");
    res.send(
      buildDeviceCsvExport(
        devices.map((device) => ({
          imei: String(device["imei"] ?? ""),
          name: (device["name"] as string | null) ?? null,
          manufacturer: String(device["manufacturer"] ?? ""),
          model: String(device["model"] ?? ""),
          firmwareVersion: (device["firmwareVersion"] as string | null) ?? null,
          lifecycleStatus: (device["lifecycleStatus"] as DeviceCsvRow["lifecycleStatus"]) ?? null,
        })),
      ),
    );
  }

  @Get("import/template")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Download the CSV template for bulk device import" })
  @ApiOkResponse({ description: "CSV template", content: { "text/csv": {} } })
  async downloadDeviceImportTemplate(@Res({ passthrough: false }) res: DownloadResponse) {
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=devices-import-template.csv");
    res.send(buildDeviceCsvTemplate());
  }

  @Get("import/columns")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Describe the bulk import columns" })
  @ApiOkResponse({ description: "Column definitions" })
  async describeDeviceImportColumns() {
    return { status: true, message: "success", data: { columns: DEVICE_CSV_COLUMNS } };
  }

  @Post()
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @RequireIdempotency()
  @UseGuards(OnboardingSettledGuard, IdempotencyGuard)
  @ApiOperation({
    summary: "Create device",
    description: "Registers a standalone GPS/IoT device before it is assigned to a vehicle.",
  })
  @ApiCreatedResponse({ type: DeviceResponse })
  async createDevice(@Body() payload: CreateDeviceDto, @Req() req: FleetRequestContext): Promise<DeviceResponse> {
    const result = await this.createDeviceUseCase.execute({
      ...payload,
      tenantId: this.tenantIdFromRequest(req),
    });
    await this.recordActivity(req, {
      entityType: "device",
      entityId: result.id,
      action: "device.created",
      summary: "Device registered",
      metadata: {
        imei: result.imei,
        manufacturer: result.manufacturer,
        model: result.model,
        lifecycleStatus: result.lifecycleStatus,
      },
    });
    return result as unknown as DeviceResponse;
  }

  @Post("import")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @RequireIdempotency()
  @UseGuards(OnboardingSettledGuard, IdempotencyGuard)
  @ApiOperation({
    summary: "Bulk import devices",
    description:
      "Registers or updates devices from a CSV. Refused whole when the file would take the tenant past its device allowance.",
  })
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" } } },
  })
  @ApiCreatedResponse({ type: BulkDeviceImportResponse })
  @ApiBadRequestResponse({ description: "Missing file, or the CSV is not readable" })
  @UseInterceptors(FileInterceptor("file", uploadLimits(MAX_DOCUMENT_UPLOAD_BYTES)))
  async bulkImportDevices(
    @UploadedFile() file: { originalname: string; mimetype: string; size: number; buffer: Buffer } | undefined,
    @Req() req: FleetRequestContext,
  ): Promise<BulkDeviceImportResponse> {
    if (!file?.buffer?.length) {
      throw new BadRequestException("Missing CSV file");
    }

    const parsed = parseUploadedCsv(() => parseDeviceCsv(file.buffer.toString("utf8")));

    if (parsed.rows.length === 0) {
      throw new BadRequestException(
        parsed.errors.length > 0
          ? `No importable rows. First problem on line ${parsed.errors[0].line}: ${parsed.errors[0].message}`
          : "The CSV contained no device rows",
      );
    }

    const result = await this.runFleetUseCase(() =>
      this.bulkImportDevicesUseCase.execute({
        rows: parsed.rows,
        skipped: parsed.errors,
        tenantId: this.tenantIdFromRequest(req),
      }),
    ) as unknown as BulkDeviceImportResponse & { created: number; updated: number; total: number };

    await this.recordActivity(req, {
      entityType: "device",
      entityId: randomUUID(),
      action: "device.bulk_imported",
      summary: "Device bulk import completed",
      metadata: {
        created: result.created,
        updated: result.updated,
        total: result.total,
      },
    });
    return result as unknown as BulkDeviceImportResponse;
  }

  /** One filter shape behind the list and the export, so they cannot diverge. */
  private async listFilters(query: DeviceListQueryDto, req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    return {
      vehicleIdIn: await this.ownedVehicleList(tenantId, req),
      query: query.query,
      ...manufacturerFilter(query.manufacturer),
      statusFilter: query.status,
      lifecycleStatus: query.lifecycleStatus,
      assigned: this.parseOptionalBoolean(query.assigned, "assigned"),
      lastSeenBuckets: query.lastSeenBucket,
      tenantId,
    };
  }

  /** An owner operator's own vehicle ids, or undefined for callers who see the whole tenant. */
  private async ownedVehicleList(tenantId: string, req: FleetRequestContext): Promise<string[] | undefined> {
    const owned = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    return owned ? [...owned] : undefined;
  }
}

function manufacturerFilter(raw: string | undefined): { manufacturer?: string; manufacturerIn?: string[] } {
  const names = (raw ?? "").split(",").map((name) => name.trim()).filter(Boolean);
  if (names.length === 0) return {};
  return names.length === 1 ? { manufacturer: names[0] } : { manufacturerIn: names };
}
