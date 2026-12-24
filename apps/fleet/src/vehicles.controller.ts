import { randomUUID } from "node:crypto";
import { DEFAULT_PAGE_SIZE, parseIdsQuery } from "@shared/pagination";
import {
  BadRequestException,
  Body,
  ConflictException,
  Res,
  Inject,
  Get,
  Headers,
  Req,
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
import { ListFuelRecordsUseCase } from "./contexts/fleet/fuel";
import { ComplianceDocumentsUseCase } from "./compliance-documents.use-case";
import { FleetFinancialsUseCase } from "./fleet-financials.use-case";
import { FleetAnalyticsUseCase } from "./fleet-analytics.use-case";
import { resolveVehicleTab, VEHICLE_TAB_HEADER, type VehicleTab } from "./contexts/fleet/vehicles/domain/vehicle-tabs";
import { applyFuelFilters, type FuelRecordView } from "./contexts/fleet/fuel/domain/fuel-analytics";
import {
  normalizeCapacityUnit,
  VEHICLE_CAPACITY_UNITS,
  VEHICLE_CAPACITY_UNIT_LABELS,
} from "./contexts/fleet/vehicles/domain/vehicle-capacity";
import {
  buildVehicleCsvExport,
  buildVehicleCsvTemplate,
  parseVehicleCsv,
  VEHICLE_CSV_COLUMNS,
} from "./contexts/fleet/vehicles/domain/vehicle-csv";
import {
  VEHICLE_QUOTA_READER,
  type VehicleQuotaReader,
} from "./contexts/fleet/vehicles/domain/ports/vehicle-quota-reader.port";
import { FleetRequestContext, type DownloadResponse } from "./base.controller";
import { Portals, OnResource } from "@shared/access";
import { BulkImportVehiclesUseCase, ListVehiclesUseCase, CreateVehicleUseCase } from "./contexts/fleet/vehicles";
import {
  VehicleSummaryResponse,
  VehicleResponse,
  BulkVehicleImportResponse,
  VehicleListResponse,
} from "./dto/fleet.schema";
import { VehicleListQueryDto, CreateVehicleDto } from "./dto/vehicle.dto";
import { MaintenanceRecordsUseCase } from "./maintenance-records.use-case";
import { TenantScoped } from "./tenant-scoped.decorator";
import {
  VEHICLE_POSITION_REPOSITORY,
  type VehiclePositionRepository,
} from "./contexts/fleet/tracking/domain/vehicle-position.repository";
import { InsightsHistoryUseCase } from "./contexts/fleet/reports/application/insights-history.use-case";
import { parseUploadedCsv } from "./fleet-error-rules";
import { errorMessage, orFallback } from "@shared/errors";
import { FLEET_VEHICLE_TYPES, type FleetVehicleType } from "./contexts/fleet/vehicles/domain/entities/vehicle.entity";
import { FLEET_ASSET_STATUSES } from "./contexts/fleet/shared/domain/fleet-status";
import { VehiclesControllerBase } from "./vehicles-base.controller";

@ApiTags("Vehicles")
@Portals("tenant")
@OnResource("tenant.vehicles")
@Controller("vehicles")
@TenantScoped()
@UseGuards(RolesGuard)
export class VehiclesController extends VehiclesControllerBase {
  constructor(
    @Inject(AuditLogService) auditLog: AuditLogService,
    @Inject(EVENT_BUS) bus: EventBus,
    @Inject(VEHICLE_POSITION_REPOSITORY) positions: VehiclePositionRepository,
    @Inject(ListVehiclesUseCase) private readonly listVehiclesUseCase: ListVehiclesUseCase,
    @Inject(CreateVehicleUseCase) private readonly createVehicleUseCase: CreateVehicleUseCase,
    @Inject(BulkImportVehiclesUseCase) private readonly bulkImportVehiclesUseCase: BulkImportVehiclesUseCase,
    @Inject(MaintenanceRecordsUseCase) private readonly maintenanceRecordsUseCase: MaintenanceRecordsUseCase,
    @Inject(VEHICLE_QUOTA_READER) private readonly vehicleQuotaReader: VehicleQuotaReader,
    @Inject(ListFuelRecordsUseCase) private readonly listFuelRecordsUseCase: ListFuelRecordsUseCase,
    @Inject(ComplianceDocumentsUseCase) private readonly complianceDocumentsUseCase: ComplianceDocumentsUseCase,
    @Inject(FleetFinancialsUseCase) private readonly fleetFinancialsUseCase: FleetFinancialsUseCase,
    @Inject(FleetAnalyticsUseCase) private readonly fleetAnalyticsUseCase: FleetAnalyticsUseCase,
    @Inject(InsightsHistoryUseCase) private readonly insights: InsightsHistoryUseCase,
  ) {
    super(auditLog, bus, positions);
  }

  /** Retrieve vehicles with optional dispatch-centric filters */

  @Get()
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.DISPATCHER)
  @ApiOperation({
    summary: "List vehicles",
    description: "Epic C (US-C01, US-C04, US-C06): list/search/filter fleet vehicles.",
  })
  @ApiQuery({ name: "query", required: false, type: String })
  @ApiQuery({ name: "status", required: false, enum: FLEET_ASSET_STATUSES })
  @ApiQuery({ name: "assigned", required: false, enum: ["true", "false"] })
  @ApiQuery({ name: "type", required: false, enum: FLEET_VEHICLE_TYPES })
  @ApiQuery({ name: "yearFrom", required: false, type: Number })
  @ApiQuery({ name: "yearTo", required: false, type: Number })
  @ApiQuery({ name: "ids", required: false, type: String, description: "Comma-separated vehicle ids, at most 100." })
  @ApiQuery({ name: "page", required: false, type: Number, description: "With page or limit the list is paged and meta carries the total." })
  @ApiQuery({ name: "limit", required: false, type: Number, description: "Page size, 1 to 100, default 20." })
  @ApiOkResponse({ type: VehicleListResponse })
  @ApiBadRequestResponse({ description: "Invalid query parameter values" })
  async listVehicles(
    @Query() query: VehicleListQueryDto,
    @Req() req: FleetRequestContext,
    @Headers(VEHICLE_TAB_HEADER) tabs?: string,
  ): Promise<VehicleListResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const tab = resolveVehicleTab(tabs);

    // The My Vehicles page is one screen with several tabs. The header picks
    // which tab's summary and list this call returns, defaulting to the
    // vehicles list so callers that send no header see what they always did.
    if (tab !== "vehicles") {
      return {
        status: true,
        message: "success",
        tab,
        data: await this.buildTabPayload(tab, tenantId, query, await this.ownedVehicleIdsVia(this.listVehiclesUseCase, tenantId, req)),
      } as unknown as VehicleListResponse;
    }

    const ids = parseIdsQuery(query.ids);
    const filters = {
      query: query.query,
      status: query.status,
      assigned: this.parseOptionalBoolean(query.assigned, "assigned"),
      tenantId,
      ownerOperatorId: this.ownerOperatorIdFromRequest(req),
      type: query.type,
      yearFrom: query.yearFrom ? parseInt(query.yearFrom, 10) : undefined,
      yearTo: query.yearTo ? parseInt(query.yearTo, 10) : undefined,
      ids: ids ? [...ids] : undefined,
    };
    // Without page or limit the whole matching list comes back, as it always has.
    if (query.page === undefined && query.limit === undefined) {
      const data = await this.withNamesAndReadings(tenantId, await this.listVehiclesUseCase.find(filters));
      return { status: true, message: "success", tab, data } as unknown as VehicleListResponse;
    }
    const { vehicles, meta } = await this.listVehiclesUseCase.findPage(filters, query.page ?? 1, query.limit ?? DEFAULT_PAGE_SIZE);
    const data = await this.withNamesAndReadings(tenantId, vehicles);
    return { status: true, message: "success", tab, data, meta } as unknown as VehicleListResponse;
  }

  private withNamesAndReadings(tenantId: string, vehicles: Awaited<ReturnType<ListVehiclesUseCase["find"]>>) {
    return this.withLatestReadings(tenantId, vehicles.map((vehicle) => vehicle.id), this.listVehiclesUseCase.withDriverNames(vehicles));
  }

  /**
   * An import matches existing vehicles by registration and updates them, so an
   * owner operator's file must not name a vehicle that belongs to someone else on
   * the account. Checked before anything is written, and refused as a whole.
   */
  private async assertImportTouchesOnlyOwnVehicles(
    rows: Array<{ registrationNumber: string }>,
    tenantId: string,
    ownerOperatorId: string | undefined,
  ): Promise<void> {
    if (!ownerOperatorId) return;

    const everyone = (await this.listVehiclesUseCase.execute({ tenantId })) as unknown as Array<{
      registrationNumber?: string;
      plateNumber?: string;
      ownerOperatorId: string | null;
    }>;
    const notTheirs = new Set(
      everyone
        .filter((vehicle) => vehicle.ownerOperatorId !== ownerOperatorId)
        .map((vehicle) => (vehicle.registrationNumber ?? vehicle.plateNumber ?? "").toUpperCase()),
    );
    const clash = rows.find((row) => notTheirs.has(row.registrationNumber.toUpperCase()));
    if (clash) {
      throw new ConflictException({
        message: `${clash.registrationNumber} is already on this account and is not one of your vehicles`,
        field: "file",
      });
    }
  }

  private async buildTabPayload(
    tab: Exclude<VehicleTab, "vehicles">,
    tenantId: string,
    query: VehicleListQueryDto,
    ownedVehicleIds: ReadonlySet<string> | null,
  ): Promise<Record<string, unknown>> {
    switch (tab) {
      case "maintenance": {
        const [summary, records] = await Promise.all([
          this.maintenanceRecordsUseCase.summary(tenantId, ownedVehicleIds),
          this.maintenanceRecordsUseCase.list(tenantId, { search: query.query }, ownedVehicleIds),
        ]);
        return { summary, items: records };
      }
      case "fuel": {
        const records = await this.listFuelRecordsUseCase.execute({ tenantId });
        const visible = ownedVehicleIds
          ? (records as unknown as Array<FuelRecordView & { vehicleId: string }>).filter((record) =>
              ownedVehicleIds.has(record.vehicleId),
            )
          : (records as unknown as FuelRecordView[]);
        const filtered = applyFuelFilters(visible, {
          query: query.query,
        });
        const totalLitres = filtered.reduce((sum, record) => sum + record.liters, 0);
        const totalCostNgn = filtered.reduce((sum, record) => sum + record.totalCost, 0);
        return {
          summary: {
            totalLitres: Math.round(totalLitres * 10) / 10,
            totalCostNgn: Math.round(totalCostNgn),
            avgPricePerLitre: totalLitres > 0 ? Math.round((totalCostNgn / totalLitres) * 10) / 10 : 0,
            transactionCount: filtered.length,
          },
          items: filtered,
        };
      }
      case "compliance": {
        const ownedIds = ownedVehicleIds ? [...ownedVehicleIds] : undefined;
        const [summary, documents] = await Promise.all([
          this.complianceDocumentsUseCase.summary(tenantId, { vehicleIds: ownedIds }),
          this.complianceDocumentsUseCase.list(tenantId, { search: query.query, vehicleIds: ownedIds }),
        ]);
        return { summary, items: documents };
      }
      case "financials": {
        const summary = await this.fleetFinancialsUseCase.summary(tenantId);
        return { summary };
      }
      case "analytics": {
        const summary = await this.fleetAnalyticsUseCase.summary(tenantId, 30);
        return { summary };
      }
    }
  }

  @Get("insights")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Vehicle Insights", description: "Per vehicle, per Lagos day: distance, driving and idle minutes, trips, night trips, harsh-driving and speeding events. behaviorTypes lists the behaviour types with an active violation rule: the habits that are scored." })
  @ApiQuery({ name: "days", required: false, type: Number })
  async getVehicleInsights(@Query("days") days: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.insights.forVehicles(
      tenantId,
      Math.min(Math.max(parseInt(days ?? "30", 10) || 30, 1), 92),
      await this.ownedVehicleIdsVia(this.listVehiclesUseCase, tenantId, req),
    );
    return { status: true, message: "success", data, behaviorTypes: await this.insights.enabledBehaviorTypes(tenantId) };
  }

  @Get("summary")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.DISPATCHER, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Vehicle summary stats", description: "Returns count of vehicles grouped by status for the calling tenant." })
  @ApiOkResponse({ type: VehicleSummaryResponse })
  async getVehicleSummary(@Req() req: FleetRequestContext): Promise<VehicleSummaryResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const ownerOperatorId = this.ownerOperatorIdFromRequest(req);
    const [counts, limit] = await Promise.all([
      this.listVehiclesUseCase.countByStatus(tenantId, ownerOperatorId),
      ownerOperatorId ? null : this.vehicleQuotaReader.findActiveVehicleLimit(tenantId),
    ]);

    // The allowance counts active vehicles, matching what POST /vehicles
    // enforces. A null limit is unlimited, which is not the same as zero, so
    // the card renders a plain count rather than a bar in that case.
    const allowance = {
      limit,
      used: counts.active,
      remaining: limit === null ? null : Math.max(limit - counts.active, 0),
      usedPercent: limit === null || limit === 0 ? null : Math.round((counts.active / limit) * 100),
      unlimited: limit === null,
    };

    return {
      status: true,
      message: "success",
      data: { ...counts, allowance },
    } as unknown as VehicleSummaryResponse;
  }

  @Get("export")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Export vehicles as CSV", description: "Returns a CSV of all vehicles for the calling tenant." })
  @ApiOkResponse({ description: "CSV file", content: { "text/csv": {} } })
  async exportVehicles(@Query() query: VehicleListQueryDto, @Req() req: FleetRequestContext, @Res({ passthrough: false }) res: DownloadResponse) {
    const tenantId = this.tenantIdFromRequest(req);
    const vehicles = await this.listVehiclesUseCase.execute({
      tenantId,
      ownerOperatorId: this.ownerOperatorIdFromRequest(req),
      query: query.query,
      status: query.status,
      assigned: this.parseOptionalBoolean(query.assigned, "assigned"),
      type: query.type,
      yearFrom: query.yearFrom ? parseInt(query.yearFrom, 10) : undefined,
      yearTo: query.yearTo ? parseInt(query.yearTo, 10) : undefined,
    }) as unknown as Array<Record<string, unknown>>;
    // Same columns as the import template, so an export can be edited and
    // imported back without reshaping it by hand.
    const csv = buildVehicleCsvExport(
      vehicles.map((v) => ({
        registrationNumber: String(v["registrationNumber"] ?? v["plateNumber"] ?? ""),
        plateNumber: (v["plateNumber"] as string | null) ?? null,
        vin: (v["vin"] as string | null) ?? null,
        make: (v["make"] as string | null) ?? null,
        model: String(v["model"] ?? ""),
        year: (v["year"] as number | null) ?? null,
        type: (v["type"] as string | null) ?? null,
        fuelType: (v["fuelType"] as string | null) ?? null,
        capacity: (v["capacity"] as number | null) ?? null,
        capacityUnit: normalizeCapacityUnit(v["capacityUnit"]),
        status: (v["status"] as string | null) ?? null,
        engineNumber: (v["engineNumber"] as string | null) ?? null,
        color: (v["color"] as string | null) ?? null,
        engineCapacityCc: (v["engineCapacityCc"] as number | null) ?? null,
        purchaseType: (v["purchaseType"] as string | null) ?? null,
      })),
    );
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=vehicles.csv");
    res.send(csv);
  }

  /** Retrieve standalone device inventory for the fleet admin Devices page */

  @Post()
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({
    summary: "Create vehicle",
    description: "Epic C (US-C01): create a new fleet vehicle.",
  })
  @ApiCreatedResponse({ type: VehicleResponse })
  async createVehicle(@Body() payload: CreateVehicleDto, @Req() req: FleetRequestContext): Promise<VehicleResponse> {
    const result = await this.runFleetUseCase(() =>
      this.createVehicleUseCase.execute({
        ...payload,
        tenantId: this.tenantIdFromRequest(req),
        ownerOperatorId: this.vehicleOwnerFromRequest(req),
        papersRequired: true,
      }),
    );
    await this.recordActivity(req, {
      entityType: "vehicle",
      entityId: result.id,
      action: "vehicle.created",
      summary: "Vehicle created",
      metadata: {
        plateNumber: result.plateNumber,
        registrationNumber: result.registrationNumber,
        model: result.model,
        status: result.status,
      },
    });
    await this.announceOwnedVehicles(req, [result.id]);
    return result as unknown as VehicleResponse;
  }

  /**
   * An owner operator's live socket follows their vehicles by id; a vehicle they
   * just added has to be pushed to it, since the socket learned its scope on connect.
   */
  private async announceOwnedVehicles(req: FleetRequestContext, vehicleIds: string[]): Promise<void> {
    const ownerOperatorId = this.ownerOperatorIdFromRequest(req);
    if (!ownerOperatorId || vehicleIds.length === 0) return;
    const tenantId = this.tenantIdFromRequest(req);
    // The vehicle is saved; the socket picks it up on its next connection.
    await orFallback(
      () => this.bus.publish(`tm.${tenantId}.vehicle.owner.assigned`, {
        id: randomUUID(),
        type: "vehicle.owner.assigned",
        version: 1,
        occurred_at: new Date().toISOString(),
        tenant_id: tenantId,
        data: { owner_operator_id: ownerOperatorId, vehicle_ids: vehicleIds },
      }),
      undefined,
      (error) => this.logger.warn(`vehicle_owner_assigned_publish_failed:${errorMessage(error)}`),
    );
  }

  /** Bulk onboarding for fleet inventory imports */

  @Get("import/template")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR)
  @ApiOperation({
    summary: "Download the bulk import CSV template",
    description:
      "Returns the CSV layout the import expects, with one example row. Same columns as the vehicle export, so an export can be edited and imported back.",
  })
  @ApiOkResponse({ description: "CSV file", content: { "text/csv": {} } })
  async downloadImportTemplate(@Res({ passthrough: false }) res: DownloadResponse): Promise<void> {
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=vehicle-import-template.csv");
    res.send(buildVehicleCsvTemplate());
  }

  @Get("import/columns")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR)
  @ApiOperation({
    summary: "Describe the bulk import columns",
    description: "The column list behind the template, so the UI can explain the format without parsing the CSV.",
  })
  @ApiOkResponse({ description: "Column definitions" })
  async describeImportColumns() {
    return { status: true, message: "success", data: { columns: VEHICLE_CSV_COLUMNS } };
  }

  @Get("capacity-units")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.DISPATCHER)
  @ApiOperation({
    summary: "List load capacity units",
    description:
      "Fills the Unit dropdown on the Add Vehicle form. Mass units resolve to a common weight; volume and pallets do not, so they are reported separately.",
  })
  @ApiOkResponse({ description: "Capacity units" })
  async listCapacityUnits() {
    return {
      status: true,
      message: "success",
      data: {
        units: VEHICLE_CAPACITY_UNITS.map((unit) => ({
          value: unit,
          label: VEHICLE_CAPACITY_UNIT_LABELS[unit],
          measures: unit === "m3" ? "volume" : unit === "pallets" ? "count" : "weight",
        })),
        default: "tons",
      },
    };
  }

  @Post("import")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiConsumes("multipart/form-data")
  @ApiOperation({
    summary: "Bulk import vehicles from CSV",
    description:
      "Upserts vehicles by registration number from an uploaded CSV. Rows that cannot be read are reported and skipped; the rest still import.",
  })
  @ApiBody({
    schema: {
      type: "object",
      required: ["file"],
      properties: { file: { type: "string", format: "binary" } },
    },
  })
  @ApiCreatedResponse({ type: BulkVehicleImportResponse })
  @ApiBadRequestResponse({ description: "Missing file, or the CSV is not readable" })
  @UseInterceptors(FileInterceptor("file", uploadLimits(MAX_DOCUMENT_UPLOAD_BYTES)))
  async bulkImportVehicles(
    @UploadedFile() file: { originalname: string; mimetype: string; size: number; buffer: Buffer } | undefined,
    @Req() req: FleetRequestContext,
  ): Promise<BulkVehicleImportResponse> {
    if (!file?.buffer?.length) {
      throw new BadRequestException("Missing CSV file");
    }

    const parsed = parseUploadedCsv(() => parseVehicleCsv(file.buffer.toString("utf8")));

    if (parsed.rows.length === 0) {
      throw new BadRequestException(
        parsed.errors.length > 0
          ? noImportableRowsMessage(parsed.errors)
          : "The CSV contained no vehicle rows",
      );
    }

    const tenantId = this.tenantIdFromRequest(req);
    const ownerOperatorId = this.ownerOperatorIdFromRequest(req);
    await this.assertImportTouchesOnlyOwnVehicles(parsed.rows, tenantId, ownerOperatorId);

    const result = await this.runFleetUseCase(() => this.bulkImportVehiclesUseCase.execute({
      ownerOperatorId: this.vehicleOwnerFromRequest(req),
      items: parsed.rows.map((row) => ({
        registrationNumber: row.registrationNumber,
        plateNumber: row.plateNumber ?? undefined,
        vin: row.vin ?? undefined,
        make: row.make ?? undefined,
        model: row.model,
        year: row.year ?? undefined,
        type: (row.type ?? undefined) as FleetVehicleType | undefined,
        fuelType: (row.fuelType ?? undefined) as never,
        capacity: row.capacity ?? undefined,
        capacityUnit: row.capacityUnit,
        status: (row.status ?? undefined) as never,
        engineNumber: row.engineNumber ?? undefined,
        color: row.color ?? undefined,
        engineCapacityCc: row.engineCapacityCc ?? undefined,
        purchaseType: (row.purchaseType ?? undefined) as never,
      })),
      tenantId,
      papersRequired: true,
    }));
    (result as unknown as Record<string, unknown>)["skipped"] = parsed.errors;
    await this.recordActivity(req, {
      entityType: "vehicle",
      entityId: randomUUID(),
      action: "vehicle.bulk_imported",
      summary: "Vehicle bulk import completed",
      metadata: {
        created: result.created,
        updated: result.updated,
        total: result.total,
      },
    });
    await this.announceOwnedVehicles(req, result.records.map((record) => record.id));
    return result as unknown as BulkVehicleImportResponse;
  }
}
