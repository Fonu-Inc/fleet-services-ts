import {
  Body,
  Res,
  Param,
  Inject,
  Get,
  Req,
  Patch,
  Delete,
  Controller,
  UseGuards,
  Post,
  Query,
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
import { BaseFleetController, FleetRequestContext, type DownloadResponse } from "./base.controller";
import { ComplianceReminderSendService, DEFAULT_COMPLIANCE_LEAD_DAYS } from "./compliance-reminder-send.service";
import {
  ComplianceDocumentsUseCase,
  ComplianceDocumentNotFoundError,
  type ComplianceDocumentListFilters,
} from "./compliance-documents.use-case";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import {
  SetComplianceReminderDto,
  RenewComplianceDocumentDto,
  CreateComplianceDocumentDto,
  UpdateComplianceDocumentDto,
  UploadComplianceDocumentDto,
  SendComplianceRemindersDto,
} from "./dto/compliance-document.dto";
import {
  ComplianceSummaryResponse,
  MissingVehiclePapersResponse,
  ComplianceDocumentResponse,
  ComplianceDocumentListResponse,
  ReminderQueuedResponse,
  MessageResponse,
  ComplianceDocumentTypesResponse,
} from "./dto/fleet.schema";
import { TenantScoped } from "./tenant-scoped.decorator";
import { Portals, OnResource } from "@shared/access";
import { rethrowAs } from "@shared/errors";
import { notFoundAs } from "./fleet-error-rules";

const documentRules = notFoundAs(ComplianceDocumentNotFoundError, "Compliance document not found");
const vehicleRules = notFoundAs(ComplianceDocumentNotFoundError, "Vehicle not found");

@ApiTags("Compliance")
@Portals("tenant")
@OnResource("tenant.documents")
@Controller("compliance")
@TenantScoped()
@UseGuards(RolesGuard)
export class ComplianceController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(ComplianceDocumentsUseCase) private readonly complianceDocumentsUseCase: ComplianceDocumentsUseCase,
    @Inject(ComplianceReminderSendService) private readonly complianceReminderSendService: ComplianceReminderSendService,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicleRepository: VehicleRepository,
  ) {
    super(auditLog, bus);
  }

  /**
   * An independent owner operator only ever sees compliance documents for
   * vehicles they own, derived from their own identity and never from a
   * caller-supplied vehicleId. Returns undefined for every other caller,
   * including the owner of an owner-operator organisation, meaning "no extra
   * scoping beyond tenant." The rule is the base controller's, so it cannot
   * drift from the rest of fleet.
   */
  private async ownerOperatorVehicleIds(
    tenantId: string,
    req: FleetRequestContext,
  ): Promise<string[] | undefined> {
    const ownerOperatorId = this.ownerOperatorIdFromRequest(req);
    if (!ownerOperatorId) return undefined;
    const vehicles = await this.vehicleRepository.findAllByOwnerOperatorId(ownerOperatorId, tenantId);
    return vehicles.map((v) => v.id);
  }

  private ownedVehicles(tenantId: string, req: FleetRequestContext) {
    return this.ownedVehicleIdsFor(this.vehicleRepository, tenantId, req);
  }

  @Get("documents")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "List compliance documents" })
  @ApiQuery({ name: "vehicleId", required: false, type: String })
  @ApiQuery({ name: "documentType", required: false, type: String })
  @ApiQuery({ name: "status", required: false, enum: ["valid", "expiring", "expired"] })
  @ApiQuery({ name: "search", required: false, type: String })
  @ApiQuery({ name: "issuedFrom", required: false, type: String })
  @ApiQuery({ name: "issuedTo", required: false, type: String })
  @ApiQuery({ name: "expiringFrom", required: false, type: String })
  @ApiQuery({ name: "expiringTo", required: false, type: String })
  @ApiOkResponse({ description: "Compliance documents array", type: ComplianceDocumentListResponse })
  async listComplianceDocuments(@Query() query: ComplianceDocumentQuery, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const vehicleIds = await this.ownerOperatorVehicleIds(tenantId, req);
    const data = await this.complianceDocumentsUseCase.list(tenantId, documentFilters(query, vehicleIds));
    return { status: true, message: "success", data };
  }

  @Post("documents")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Create compliance document" })
  @ApiCreatedResponse({ description: "Document created", type: ComplianceDocumentResponse })
  async createComplianceDocument(@Body() body: CreateComplianceDocumentDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    return rethrowAs(async () => {
      const data = await this.complianceDocumentsUseCase.create(tenantId, body, await this.ownedVehicles(tenantId, req));
      return { status: true, message: "success", data };
    }, vehicleRules);
  }

  @Get("documents/history")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({
    summary: "List compliance documents including superseded ones",
    description: "Renewing a document supersedes the previous record rather than overwriting it. This returns the whole chain, which is what proves cover on a past date.",
  })
  @ApiQuery({ name: "vehicleId", required: false, type: String })
  @ApiQuery({ name: "documentType", required: false, type: String })
  @ApiOkResponse({ description: "Compliance documents array", type: ComplianceDocumentListResponse })
  async listComplianceDocumentHistory(
    @Query("vehicleId") vehicleId: string,
    @Query("documentType") documentType: string,
    @Req() req: FleetRequestContext,
  ) {
    const tenantId = this.tenantIdFromRequest(req);
    const vehicleIds = await this.ownerOperatorVehicleIds(tenantId, req);
    const data = await this.complianceDocumentsUseCase.history(tenantId, {
      vehicleId: vehicleIds ? undefined : vehicleId, vehicleIds, documentType,
    });
    return { status: true, message: "success", data };
  }

  @Portals("tenant", "service")
  @Get("documents/summary")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Compliance documents summary" })
  @ApiOkResponse({ description: "Summary counts", type: ComplianceSummaryResponse })
  async getComplianceDocumentsSummary(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const vehicleIds = await this.ownerOperatorVehicleIds(tenantId, req);
    const data = await this.complianceDocumentsUseCase.summary(tenantId, { vehicleIds });
    return { status: true, message: "success", data };
  }

  @Get("documents/missing-papers")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Required vehicle papers with no document on file, one row per vehicle and paper" })
  @ApiOkResponse({ description: "Missing papers", type: MissingVehiclePapersResponse })
  async getMissingVehiclePapers(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const vehicleIds = await this.ownerOperatorVehicleIds(tenantId, req);
    const data = await this.complianceDocumentsUseCase.missingPapers(tenantId, { vehicleIds });
    return { status: true, message: "success", data };
  }

  @Get("document-types")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Document types in use", description: "The distinct documentType values of the caller's current documents." })
  @ApiOkResponse({ description: "Document types", type: ComplianceDocumentTypesResponse })
  async listComplianceDocumentTypes(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const vehicleIds = await this.ownerOperatorVehicleIds(tenantId, req);
    const data = await this.complianceDocumentsUseCase.documentTypes(tenantId, { vehicleIds });
    return { status: true, message: "success", data };
  }

  @Get("documents/export")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({
    summary: "Export compliance documents as CSV",
    description: "Takes the same filters as the documents list and exports exactly the rows it shows.",
  })
  @ApiQuery({ name: "vehicleId", required: false, type: String })
  @ApiQuery({ name: "documentType", required: false, type: String })
  @ApiQuery({ name: "status", required: false, enum: ["valid", "expiring", "expired"] })
  @ApiQuery({ name: "search", required: false, type: String })
  @ApiQuery({ name: "issuedFrom", required: false, type: String })
  @ApiQuery({ name: "issuedTo", required: false, type: String })
  @ApiQuery({ name: "expiringFrom", required: false, type: String })
  @ApiQuery({ name: "expiringTo", required: false, type: String })
  @ApiOkResponse({ description: "CSV file", content: { "text/csv": {} } })
  async exportComplianceDocuments(
    @Query() query: ComplianceDocumentQuery,
    @Req() req: FleetRequestContext,
    @Res({ passthrough: false }) res: DownloadResponse,
  ) {
    const tenantId = this.tenantIdFromRequest(req);
    const vehicleIds = await this.ownerOperatorVehicleIds(tenantId, req);
    const csv = await this.complianceDocumentsUseCase.export(tenantId, documentFilters(query, vehicleIds));
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=compliance-documents.csv");
    res.send(csv);
  }

  @Patch("documents/:id")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Update compliance document" })
  @ApiOkResponse({ description: "Updated", type: ComplianceDocumentResponse })
  async updateComplianceDocument(@Param("id") id: string, @Body() body: UpdateComplianceDocumentDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    return rethrowAs(async () => {
      const data = await this.complianceDocumentsUseCase.update(tenantId, id, body, await this.ownedVehicles(tenantId, req));
      return { status: true, message: "success", data };
    }, documentRules);
  }

  @Delete("documents/:id")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Delete compliance document" })
  @ApiOkResponse({ description: "Deleted", type: MessageResponse })
  async deleteComplianceDocument(@Param("id") id: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    return rethrowAs(async () => {
      await this.complianceDocumentsUseCase.delete(tenantId, id, await this.ownedVehicles(tenantId, req));
      return { status: true, message: "success" };
    }, documentRules);
  }

  @Post("documents/:id/upload")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Set file URL for a compliance document" })
  @ApiOkResponse({ description: "File URL updated", type: ComplianceDocumentResponse })
  async uploadComplianceDocument(@Param("id") id: string, @Body() body: UploadComplianceDocumentDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    return rethrowAs(async () => {
      const data = await this.complianceDocumentsUseCase.setFileUrl(tenantId, id, body.fileUrl, body.fileSize ?? null, await this.ownedVehicles(tenantId, req));
      return { status: true, message: "success", data };
    }, documentRules);
  }

  @Post("documents/:id/renew")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Renew a compliance document" })
  @ApiOkResponse({ description: "Document renewed", type: ComplianceDocumentResponse })
  async renewComplianceDocument(@Param("id") id: string, @Body() body: RenewComplianceDocumentDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    return rethrowAs(async () => {
      const data = await this.complianceDocumentsUseCase.renew(tenantId, id, body, await this.ownedVehicles(tenantId, req));
      return { status: true, message: "success", data };
    }, documentRules);
  }

  @Patch("documents/:id/reminder")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Set reminder days for a compliance document" })
  @ApiOkResponse({ description: "Reminder updated", type: ComplianceDocumentResponse })
  async setComplianceDocumentReminder(@Param("id") id: string, @Body() body: SetComplianceReminderDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    return rethrowAs(async () => {
      const data = await this.complianceDocumentsUseCase.updateReminder(tenantId, id, body.reminderDays, await this.ownedVehicles(tenantId, req));
      return { status: true, message: "success", data };
    }, documentRules);
  }

  @Post("reminders/send")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({
    summary: "Send compliance reminder emails",
    description:
      "Mails the address given a list of this account's documents that expire within leadDays (default 30) or already have. Nothing is sent when none are due; queued is then 0.",
  })
  @ApiOkResponse({ description: "Reminders queued", type: ReminderQueuedResponse })
  async sendComplianceReminders(@Body() payload: SendComplianceRemindersDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const leadDays = payload.leadDays ?? DEFAULT_COMPLIANCE_LEAD_DAYS;
    const result = await this.complianceReminderSendService.send(
      tenantId,
      payload.recipientEmail,
      leadDays,
      await this.ownerOperatorVehicleIds(tenantId, req),
    );
    return {
      status: true,
      message: "success",
      data: {
        queued: result.queued,
        recipient: result.recipient,
        message: `Sent a reminder for ${result.queued} document(s) to ${result.recipient}`,
      },
    };
  }
}

type ComplianceDocumentQuery = Partial<
  Record<
    "vehicleId" | "documentType" | "status" | "search" | "issuedFrom" | "issuedTo" | "expiringFrom" | "expiringTo",
    string
  >
>;

// An owner-operator's scope comes from their identity, so a vehicleId they
// pass is ignored rather than trusted.
function documentFilters(query: ComplianceDocumentQuery, vehicleIds: string[] | undefined): ComplianceDocumentListFilters {
  return {
    vehicleId: vehicleIds ? undefined : query.vehicleId,
    vehicleIds,
    documentType: query.documentType,
    status: query.status as ComplianceDocumentListFilters["status"],
    search: query.search,
    issuedFrom: query.issuedFrom,
    issuedTo: query.issuedTo,
    expiringFrom: query.expiringFrom,
    expiringTo: query.expiringTo,
  };
}
