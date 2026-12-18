import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  Body,
  Param,
  Inject,
  Get,
  Req,
  Res,
  Controller,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Post,
  Query,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { MAX_DOCUMENT_UPLOAD_BYTES, uploadLimits } from "@shared/http";
import { noImportableRowsMessage } from "@shared/csv";
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOperation,
  ApiQuery,
  ApiBadRequestResponse,
  ApiOkResponse,
  ApiTags,
} from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { RequireIdempotency, Roles, Role, IdempotencyGuard, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { buildLicense } from "./contexts/fleet/drivers/application/use-cases/driver-detail.use-case";
import { DriverBehaviorUseCase } from "./contexts/fleet/drivers/application/use-cases/driver-behavior.use-case";
import {
  buildDriverCsvExport,
  buildDriverCsvTemplate,
  parseDriverCsv,
  DRIVER_CSV_COLUMNS,
} from "./contexts/fleet/drivers/domain/driver-csv";
import {
  applyDriverRosterFilters,
  buildDriverAllowance,
  scoreBandFor,
  summarizeDriverLicences,
  summarizeDriverStatuses,
  tallyDriverJobs,
  tripBandFor,
  DRIVER_SCORE_BANDS,
  EMPTY_DRIVER_JOB_TALLY,
  DRIVER_TRIP_BANDS,
  type DriverRosterRow,
} from "./contexts/fleet/drivers/domain/driver-roster";
import {
  DRIVER_QUOTA_READER,
  type DriverQuotaReader,
} from "./contexts/fleet/drivers/domain/ports/driver-quota-reader.port";
import { Portals, OnResource } from "@shared/access";
import { paginate, parseIdsQuery } from "@shared/pagination";
import {
  DISPATCH_JOBS_READER,
  type DispatchJobsReader,
} from "./contexts/fleet/dispatch/domain/ports/dispatch-jobs-reader.port";
import { FleetRequestContext, type DownloadResponse } from "./base.controller";
import {
  BulkImportDriversUseCase,
  CreateDriverUseCase,
  ListDriversUseCase,
  SetDriverStatusUseCase,
} from "./contexts/fleet/drivers";
import { normalizeDriverStatus, DRIVER_STATUS_INPUTS } from "./contexts/fleet/drivers/domain/entities/driver.entity";
import { CreateDriverDto, DriverListQueryDto, SuspendDriverDto } from "./dto/driver.dto";
import { BulkDriverImportResponse, DriverListResponse, DriverResponse } from "./dto/fleet.schema";
import { TenantScoped } from "./tenant-scoped.decorator";
import { InsightsHistoryUseCase } from "./contexts/fleet/reports/application/insights-history.use-case";
import { parseUploadedCsv } from "./fleet-error-rules";
import { on } from "@shared/errors";
import { DriversControllerBase } from "./drivers-base.controller";

@ApiTags("Drivers")
@Portals("tenant")
@OnResource("tenant.drivers")
@Controller("drivers")
@TenantScoped()
@UseGuards(RolesGuard)
export class DriversController extends DriversControllerBase {
  constructor(
    @Inject(AuditLogService) auditLog: AuditLogService,
    @Inject(EVENT_BUS) bus: EventBus,
    @Inject(ListDriversUseCase) listDriversUseCase: ListDriversUseCase,
    @Inject(VEHICLE_REPOSITORY) vehicleRepository: VehicleRepository,
    @Inject(CreateDriverUseCase) private readonly createDriverUseCase: CreateDriverUseCase,
    @Inject(SetDriverStatusUseCase) private readonly setDriverStatusUseCase: SetDriverStatusUseCase,
    @Inject(BulkImportDriversUseCase) private readonly bulkImportDriversUseCase: BulkImportDriversUseCase,
    @Inject(DRIVER_QUOTA_READER) private readonly driverQuotaReader: DriverQuotaReader,
    @Inject(DISPATCH_JOBS_READER) private readonly dispatchJobs: DispatchJobsReader,
    @Inject(DriverBehaviorUseCase) private readonly driverBehaviorUseCase: DriverBehaviorUseCase,
    @Inject(InsightsHistoryUseCase) private readonly insights: InsightsHistoryUseCase,
  ) {
    super(auditLog, bus, listDriversUseCase, vehicleRepository);
  }

  @Get()
  @Roles(Role.ENTERPRISE_ADMIN, Role.DISPATCHER)
  @ApiOperation({
    summary: "List drivers",
    description: "Epic C (US-C02, US-C04, US-C06): list/search/filter drivers.",
  })
  @ApiQuery({ name: "query", required: false, type: String })
  @ApiQuery({ name: "status", required: false, enum: DRIVER_STATUS_INPUTS })
  @ApiQuery({ name: "assigned", required: false, enum: ["true", "false"] })
  @ApiQuery({ name: "ids", required: false, type: String, description: "Comma-separated driver ids, at most 100; send limit=100 to get them in one page." })
  @ApiOkResponse({ type: DriverListResponse })
  @ApiBadRequestResponse({ description: "Invalid query parameter values" })
  async listDrivers(@Query() query: DriverListQueryDto, @Req() req: FleetRequestContext): Promise<DriverListResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const ids = parseIdsQuery(query.ids);
    const roster = await this.buildRoster(tenantId, query, req);
    const { items, meta } = paginate(ids ? roster.items.filter((driver) => ids.has(String((driver as { id?: unknown }).id))) : roster.items, query);
    return { status: true, message: "success", data: items, meta } as unknown as DriverListResponse;
  }

  @Get("insights")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Driver Insights", description: "Per driver, per Lagos day: distance, driving and idle minutes, trips and night trips of the vehicle assigned to them, and their harsh-driving and speeding events. behaviorTypes lists the behaviour types with an active violation rule: the habits that are scored." })
  @ApiQuery({ name: "days", required: false, type: Number })
  async getDriverInsights(@Query("days") days: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.insights.forDrivers(
      tenantId,
      Math.min(Math.max(parseInt(days ?? "30", 10) || 30, 1), 92),
      await this.ownedDriverIds(tenantId, req),
      await this.ownedVehicleIds(tenantId, req),
    );
    return { status: true, message: "success", data, behaviorTypes: await this.insights.enabledBehaviorTypes(tenantId) };
  }

  @Get("summary")
  @Roles(Role.ENTERPRISE_ADMIN, Role.DISPATCHER)
  @ApiOperation({
    summary: "Driver roster summary",
    description:
      "Status counts, drivers on a started job (onJob) and the plan allowance behind the cards at the top of the Drivers tab.",
  })
  @ApiOkResponse({ description: "Roster summary" })
  async getDriverSummary(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const owned = await this.ownedDriverIds(tenantId, req);
    const [drivers, limit, jobs] = await Promise.all([
      this.listDriversUseCase.execute({ tenantId }),
      owned ? null : this.driverQuotaReader.findDriverLimit(tenantId),
      this.dispatchJobs.listJobs(tenantId),
    ]);

    const scoped = (drivers as unknown as Array<Record<string, unknown>>).filter(
      (driver) => owned === null || owned.has(String(driver["id"])),
    );
    const counts = summarizeDriverStatuses(scoped as unknown as Array<{ status: string }>);
    const tally = tallyDriverJobs(jobs);
    const onJob = scoped.filter((driver) => tally.get(String(driver["id"]))?.onJob).length;
    return {
      status: true,
      message: "success",
      // The allowance counts every driver on the roster, suspended included: a
      // suspended driver still occupies a seat until they are deleted.
      data: { ...counts, onJob, allowance: buildDriverAllowance(limit, counts.total) },
    };
  }

  @Get("licences/summary")
  @Roles(Role.ENTERPRISE_ADMIN, Role.DISPATCHER)
  @ApiOperation({
    summary: "Driver licence summary",
    description:
      "Licence counts over every driver in scope: valid, expiring within expiringWithinDays, expired, and noExpiry (no date on file). complianceRate is valid over drivers with an expiry date, null when none has one.",
  })
  @ApiOkResponse({ description: "Licence summary" })
  async getDriverLicenceSummary(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const owned = await this.ownedDriverIds(tenantId, req);
    const drivers = (await this.listDriversUseCase.execute({ tenantId })) as unknown as Array<Record<string, unknown>>;
    const states = drivers
      .filter((driver) => owned === null || owned.has(String(driver["id"])))
      .map((driver) => buildLicense("", (driver["licenseExpiryDate"] as string | null) ?? null).state);
    return { status: true, message: "success", data: summarizeDriverLicences(states) };
  }

  @Get("filters")
  @Roles(Role.ENTERPRISE_ADMIN, Role.DISPATCHER)
  @ApiOperation({
    summary: "Roster filter options",
    description: "The score bands, trip bands and channels the filter panel offers.",
  })
  @ApiOkResponse({ description: "Filter options" })
  async getDriverFilterOptions() {
    return {
      status: true,
      message: "success",
      data: {
        scoreBands: DRIVER_SCORE_BANDS,
        tripBands: DRIVER_TRIP_BANDS,
        channels: ["whatsapp", "sms", "voice", "email"],
        statuses: ["active", "available", "offline", "suspended"],
      },
    };
  }

  @Get("export")
  @Roles(Role.ENTERPRISE_ADMIN)
  @ApiOperation({
    summary: "Export drivers as CSV",
    description: "Same columns as the bulk import template, so an export can be edited and imported back.",
  })
  @ApiOkResponse({ description: "CSV file", content: { "text/csv": {} } })
  async exportDrivers(
    @Query() query: DriverListQueryDto,
    @Req() req: FleetRequestContext,
    @Res({ passthrough: false }) res: DownloadResponse,
  ): Promise<void> {
    const tenantId = this.tenantIdFromRequest(req);
    const roster = await this.buildRoster(tenantId, query, req);

    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=drivers.csv");
    res.send(
      buildDriverCsvExport(
        roster.raw.map((driver) => ({
          firstName: String(driver["firstName"] ?? ""),
          lastName: String(driver["lastName"] ?? ""),
          phone: (driver["phone"] as string | null) ?? null,
          email: (driver["email"] as string | null) ?? null,
          licenseNumber: String(driver["licenseNumber"] ?? ""),
          licenseExpiryDate: (driver["licenseExpiryDate"] as string | null) ?? null,
          preferredChannel: (driver["communicationPreference"] as string | null) ?? null,
          status: (driver["status"] as string | null) ?? null,
        })),
      ),
    );
  }

  @Get("import/template")
  @Roles(Role.ENTERPRISE_ADMIN)
  @ApiOperation({ summary: "Download the bulk upload CSV template" })
  @ApiOkResponse({ description: "CSV file", content: { "text/csv": {} } })
  async downloadDriverTemplate(@Res({ passthrough: false }) res: DownloadResponse): Promise<void> {
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=driver-import-template.csv");
    res.send(buildDriverCsvTemplate());
  }

  @Get("import/columns")
  @Roles(Role.ENTERPRISE_ADMIN)
  @ApiOperation({ summary: "Describe the bulk upload columns" })
  @ApiOkResponse({ description: "Column definitions" })
  async describeDriverImportColumns() {
    return { status: true, message: "success", data: { columns: DRIVER_CSV_COLUMNS } };
  }

  /**
   * Trip counts and behaviour scores each come from one call for the whole
   * roster rather than one per driver: a hundred drivers must not become a
   * hundred round trips.
   */
  private async buildRoster(tenantId: string, query: DriverListQueryDto, req?: FleetRequestContext) {
    const owned = req ? await this.ownedDriverIds(tenantId, req) : null;
    const [drivers, jobs] = await Promise.all([
      this.listDriversUseCase.execute({
        tenantId,
        status: normalizeDriverStatus(query.status),
        assigned: this.parseOptionalBoolean(query.assigned, "assigned"),
      }),
      this.dispatchJobs.listJobs(tenantId),
    ]);

    const tally = tallyDriverJobs(jobs);

    const raw = (drivers as unknown as Array<Record<string, unknown>>).filter(
      (driver) => owned === null || owned.has(String(driver["id"])),
    );
    const scores = await this.driverBehaviorUseCase.scoresForDrivers(
      tenantId,
      raw.map((driver) => String(driver["id"])),
    );
    const rows: DriverRosterRow[] = raw.map((driver) => {
      const id = String(driver["id"]);
      const behaviorScore = scores.get(id)?.overall ?? null;
      const { trips, completedTrips } = tally.get(id) ?? EMPTY_DRIVER_JOB_TALLY;
      return {
        id,
        name: String(driver["name"] ?? ""),
        phone: (driver["phone"] as string | null) ?? null,
        email: (driver["email"] as string | null) ?? null,
        licenseNumber: String(driver["licenseNumber"] ?? ""),
        status: String(driver["status"] ?? ""),
        behaviorScore,
        trips,
        completedTrips,
        preferredChannel: String(driver["communicationPreference"] ?? "whatsapp"),
      };
    });

    const filtered = applyDriverRosterFilters(rows, {
      query: query.query,
      scoreBand: query.scoreBand,
      tripBand: query.tripBand,
      preferredChannel: query.preferredChannel,
    });
    const keep = new Set(filtered.map((row) => row.id));
    const rawById = new Map(raw.map((driver) => [String(driver["id"]), driver]));

    return {
      raw: raw.filter((driver) => keep.has(String(driver["id"]))),
      items: filtered.map((row) => {
        const driver = rawById.get(row.id);
        const license = buildLicense("", (driver?.["licenseExpiryDate"] as string | null) ?? null);
        return {
          ...driver,
          behaviorScore: row.behaviorScore,
          scoreBand: scoreBandFor(row.behaviorScore),
          trips: row.trips,
          completedTrips: row.completedTrips,
          tripBand: tripBandFor(row.completedTrips),
          onJob: tally.get(row.id)?.onJob ?? false,
          licenseDaysUntilExpiry: license.daysUntilExpiry,
          licenseState: license.state,
          preferredChannel: row.preferredChannel,
        };
      }),
    };
  }

  /** Register a new driver */

  @Post()
  @Roles(Role.ENTERPRISE_ADMIN)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({
    summary: "Create driver",
    description: "Epic C (US-C02): create a new driver record.",
  })
  @ApiCreatedResponse({ type: DriverResponse })
  async createDriver(@Body() payload: CreateDriverDto, @Req() req: FleetRequestContext): Promise<DriverResponse> {
    const result = await this.createDriverUseCase.execute({
      ...payload,
      tenantId: this.tenantIdFromRequest(req),
    });
    await this.recordActivity(req, {
      entityType: "driver",
      entityId: result.id,
      action: "driver.created",
      summary: "Driver created",
      metadata: {
        name: result.name,
        licenseNumber: result.licenseNumber,
        status: result.status,
      },
    });
    return result as unknown as DriverResponse;
  }

  /** Bulk onboarding for driver records */

  @Post("import")
  @Roles(Role.ENTERPRISE_ADMIN)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({
    summary: "Bulk import drivers",
    description: "Epic C (US-C05): bulk upsert drivers by license number.",
  })
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" } } },
  })
  @ApiCreatedResponse({ type: BulkDriverImportResponse })
  @ApiBadRequestResponse({ description: "Missing file, or the CSV is not readable" })
  @UseInterceptors(FileInterceptor("file", uploadLimits(MAX_DOCUMENT_UPLOAD_BYTES)))
  async bulkImportDrivers(
    @UploadedFile() file: { originalname: string; mimetype: string; size: number; buffer: Buffer } | undefined,
    @Req() req: FleetRequestContext,
  ): Promise<BulkDriverImportResponse> {
    if (!file?.buffer?.length) {
      throw new BadRequestException("Missing CSV file");
    }

    const parsed = parseUploadedCsv(() => parseDriverCsv(file.buffer.toString("utf8")));

    if (parsed.rows.length === 0) {
      throw new BadRequestException(
        parsed.errors.length > 0
          ? noImportableRowsMessage(parsed.errors)
          : "The CSV contained no driver rows",
      );
    }

    const result = await this.bulkImportDriversUseCase.execute({
      items: parsed.rows.map((row) => ({
        firstName: row.firstName,
        lastName: row.lastName,
        name: `${row.firstName} ${row.lastName}`,
        phone: row.phone ?? undefined,
        email: row.email ?? undefined,
        licenseNumber: row.licenseNumber,
        licenseExpiryDate: row.licenseExpiryDate ?? undefined,
        communicationPreference: (row.preferredChannel ?? undefined) as never,
        status: (row.status ?? undefined) as never,
      })),
      tenantId: this.tenantIdFromRequest(req),
    });
    (result as unknown as Record<string, unknown>)["skipped"] = parsed.errors;
    await this.recordActivity(req, {
      entityType: "driver",
      entityId: randomUUID(),
      action: "driver.bulk_imported",
      summary: "Driver bulk import completed",
      metadata: {
        created: result.created,
        updated: result.updated,
        total: result.total,
      },
    });
    return result as unknown as BulkDriverImportResponse;
  }

  @Post(":id/suspend")
  @Roles(Role.ENTERPRISE_ADMIN)
  @ApiOperation({
    summary: "Suspend a driver",
    description:
      "Suspends the driver and releases any vehicle assignment. A suspended driver keeps their seat on the plan until deleted.",
  })
  @ApiOkResponse({ type: DriverResponse })
  async suspendDriver(
    @Param("id") id: string,
    @Body() payload: SuspendDriverDto,
    @Req() req: FleetRequestContext,
  ): Promise<DriverResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, id);
    const result = await this.setDriverStatusUseCase.execute({ id, tenantId, status: "suspended" });
    await this.recordActivity(req, {
      entityType: "driver",
      entityId: id,
      action: "driver.suspended",
      summary: payload?.reason ? `Driver suspended: ${payload.reason}` : "Driver suspended",
      metadata: { reason: payload?.reason ?? null },
    });
    return result as unknown as DriverResponse;
  }

  @Post(":id/reinstate")
  @Roles(Role.ENTERPRISE_ADMIN)
  @ApiOperation({
    summary: "Reinstate a suspended driver",
    description: "Returns the driver to available. They are not re-assigned to their previous vehicle.",
  })
  @ApiOkResponse({ type: DriverResponse })
  async reinstateDriver(@Param("id") id: string, @Req() req: FleetRequestContext): Promise<DriverResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, id);
    const result = await this.setDriverStatusUseCase.execute({ id, tenantId, status: "available" });
    await this.recordActivity(req, {
      entityType: "driver",
      entityId: id,
      action: "driver.reinstated",
      summary: "Driver reinstated",
    });
    return result as unknown as DriverResponse;
  }

}
