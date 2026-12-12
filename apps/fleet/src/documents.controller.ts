import {
  HttpException,
  NotFoundException,
  HttpStatus,
  UploadedFile,
  UseInterceptors,
  Param,
  Inject,
  Get,
  BadRequestException,
  Req,
  Controller,
  UseGuards,
  Post,
  Query,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { StorageQuotaExceededError } from "./storage-reporter.service";
import { MAX_DOCUMENT_UPLOAD_BYTES, uploadLimits } from "@shared/http";
import {
  ApiConsumes,
  ApiCreatedResponse,
  ApiOperation,
  ApiQuery,
  ApiBody,
  ApiOkResponse,
  ApiTags,
} from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Roles, Role, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, FleetRequestContext } from "./base.controller";
import {
  GetDownloadUrlUseCase,
  ListAccessLogUseCase,
  ListDocumentsUseCase,
  UploadDocumentUseCase,
  DocumentTooLargeError,
  DocumentTypeNotAllowedError,
  DocumentRejectedByScannerError,
  EntityType,
  DocumentType,
} from "./contexts/fleet/documents";
import {
  DocumentResponse,
  DocumentListResponse,
  DownloadUrlResponse,
  AccessLogListResponse,
} from "./dto/fleet.schema";
import { TenantScoped } from "./tenant-scoped.decorator";
import { Portals, OnResource } from "@shared/access";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { DRIVER_REPOSITORY, type DriverRepository } from "./contexts/fleet/drivers/domain/repositories/driver.repository";
import { DISPATCH_JOBS_READER, type DispatchJobsReader } from "./contexts/fleet/dispatch/domain/ports/dispatch-jobs-reader.port";
import { DOCUMENT_REPOSITORY, type DocumentRepository } from "./contexts/fleet/documents/domain/document.repository";
import { ownedDriverIdsFrom } from "./contexts/fleet/drivers/domain/driver-roster";

@ApiTags("Documents")
@Portals("tenant")
@OnResource("tenant.documents")
@Controller("documents")
@TenantScoped()
@UseGuards(RolesGuard)
export class DocumentsController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(UploadDocumentUseCase) private readonly uploadDocumentUseCase: UploadDocumentUseCase,
    @Inject(GetDownloadUrlUseCase) private readonly getDownloadUrlUseCase: GetDownloadUrlUseCase,
    @Inject(ListDocumentsUseCase) private readonly listDocumentsUseCase: ListDocumentsUseCase,
    @Inject(ListAccessLogUseCase) private readonly listAccessLogUseCase: ListAccessLogUseCase,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(DRIVER_REPOSITORY) private readonly drivers: DriverRepository,
    @Inject(DISPATCH_JOBS_READER) private readonly dispatchJobs: DispatchJobsReader,
    @Inject(DOCUMENT_REPOSITORY) private readonly documents: DocumentRepository,
  ) {
    super(auditLog, bus);
  }

  @Post()
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.DISPATCHER, Role.OPERATIONS_MANAGER)
  @UseInterceptors(FileInterceptor("file", uploadLimits(MAX_DOCUMENT_UPLOAD_BYTES)))
  @ApiConsumes("multipart/form-data")
  @ApiBody({ schema: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" } } } })
  @ApiOperation({ summary: "Upload document — J01" })
  @ApiQuery({ name: "entityType", required: true, enum: ["job", "vehicle", "driver"] })
  @ApiQuery({ name: "entityId", required: true, type: String })
  @ApiQuery({ name: "docType", required: true, enum: ["pod", "invoice", "permit", "other"] })
  @ApiCreatedResponse({ type: DocumentResponse })
  async uploadDocument(
    @UploadedFile() file: { buffer: Buffer; originalname: string; mimetype: string; size: number },
    @Query("entityType") entityType: string,
    @Query("entityId") entityId: string,
    @Query("docType") docType: string,
    @Req() req: FleetRequestContext,
  ): Promise<DocumentResponse> {
    const validEntityTypes: EntityType[] = ["job", "vehicle", "driver"];
    const validDocTypes: DocumentType[] = ["pod", "invoice", "permit", "other"];
    if (!validEntityTypes.includes(entityType as EntityType)) throw new BadRequestException("invalid entityType");
    if (!validDocTypes.includes(docType as DocumentType)) throw new BadRequestException("invalid docType");
    if (!file) throw new BadRequestException("file is required");

    const tenantId = this.tenantIdFromRequest(req);
    await this.assertEntityInScope(tenantId, req, entityType, entityId);
    let doc;
    try {
      doc = await this.uploadDocumentUseCase.execute({
        tenantId,
        entityType: entityType as EntityType,
        entityId,
        docType: docType as DocumentType,
        filename: file.originalname,
        contentType: file.mimetype,
        buffer: file.buffer,
        uploadedBy: req.user?.userId ?? "system",
      });
    } catch (error) {
      if (error instanceof StorageQuotaExceededError) {
        // 413 rather than 400: the request was well formed and the tenant is
        // simply out of room, which the caller has to tell apart from a bug.
        throw new HttpException(error.message, HttpStatus.PAYLOAD_TOO_LARGE);
      }
      if (
        error instanceof DocumentTooLargeError ||
        error instanceof DocumentTypeNotAllowedError ||
        error instanceof DocumentRejectedByScannerError
      ) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
    await this.recordActivity(req, {
      entityType: "document",
      entityId: doc.id,
      action: "document.uploaded",
      summary: "Document uploaded",
      metadata: {
        entityType,
        entityId,
        docType,
        filename: file.originalname,
      },
    });

    return { status: true, message: "uploaded", data: { ...doc.toPrimitives(), uploadedAt: doc.uploadedAt.toISOString(), expiresAt: doc.expiresAt?.toISOString() ?? null } } as unknown as DocumentResponse;
  }

  @Get()
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.DISPATCHER, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "List documents for an entity — J01" })
  @ApiQuery({ name: "entityType", required: true, enum: ["job", "vehicle", "driver"] })
  @ApiQuery({ name: "entityId", required: true, type: String })
  @ApiOkResponse({ type: DocumentListResponse })
  async listDocuments(
    @Req() req: FleetRequestContext,
    @Query("entityType") entityType: string,
    @Query("entityId") entityId: string,
  ): Promise<DocumentListResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertEntityInScope(tenantId, req, entityType, entityId);
    const docs = await this.listDocumentsUseCase.execute(tenantId, entityType as EntityType, entityId);
    const data = docs.map((d) => ({ ...d.toPrimitives(), uploadedAt: d.uploadedAt.toISOString(), expiresAt: d.expiresAt?.toISOString() ?? null }));
    return { status: true, message: "success", data } as unknown as DocumentListResponse;
  }

  @Get(":id/download-url")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.DISPATCHER, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Get secure download URL — J02" })
  @ApiOkResponse({ type: DownloadUrlResponse })
  async getDocumentDownloadUrl(
    @Param("id") id: string,
    @Req() req: FleetRequestContext,
  ): Promise<DownloadUrlResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    if (this.ownerOperatorIdFromRequest(req)) {
      const doc = await this.documents.findById(id, tenantId);
      if (!doc) throw new NotFoundException("Document not found");
      await this.assertEntityInScope(tenantId, req, doc.entityType, doc.entityId);
    }
    const result = await this.getDownloadUrlUseCase.execute(
      tenantId,
      id,
      req.user?.userId ?? "system",
      req.ip ?? "unknown",
    );
    return { status: true, message: "success", data: result } as unknown as DownloadUrlResponse;
  }

  @Get(":id/access-log")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Document access log — J04" })
  @ApiOkResponse({ type: AccessLogListResponse })
  async getDocumentAccessLog(
    @Param("id") docId: string,
    @Req() req: FleetRequestContext,
  ): Promise<AccessLogListResponse> {
    const entries = await this.listAccessLogUseCase.execute(this.tenantIdFromRequest(req), docId);
    const data = entries.map((e) => ({ ...e, at: e.at.toISOString() }));
    return { status: true, message: "success", data } as unknown as AccessLogListResponse;
  }

  /** A guest owner operator reaches documents only on their own vehicles, their drivers, or jobs using either. */
  private async assertEntityInScope(tenantId: string, req: FleetRequestContext, entityType: string, entityId: string): Promise<void> {
    const vehicleIds = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    if (!vehicleIds) return;
    if (entityType === "vehicle" && vehicleIds.has(entityId)) return;
    const driverIds = ownedDriverIdsFrom(vehicleIds, await this.drivers.findAll({ tenantId }));
    if (entityType === "driver" && driverIds.has(entityId)) return;
    if (entityType === "job") {
      const job = await this.dispatchJobs.getJob(tenantId, entityId);
      if (job && ((job.assignedVehicleId && vehicleIds.has(job.assignedVehicleId)) || (job.assignedDriverId && driverIds.has(job.assignedDriverId)))) return;
    }
    throw new NotFoundException("Not found");
  }
}
