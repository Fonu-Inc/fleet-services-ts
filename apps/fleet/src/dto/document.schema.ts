import { ApiProperty } from "@nestjs/swagger";
import { StandardApiResponse } from "@shared/openapi";
import { DOCUMENT_ENTITY_TYPES, DOCUMENT_TYPES } from "../contexts/fleet/documents/domain/document.entity";

export class DocumentSchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ enum: DOCUMENT_ENTITY_TYPES }) entityType!: string;
  @ApiProperty() entityId!: string;
  @ApiProperty({ enum: DOCUMENT_TYPES }) docType!: string;
  @ApiProperty() filename!: string;
  @ApiProperty() contentType!: string;
  @ApiProperty() sizeBytes!: number;
  @ApiProperty() uploadedBy!: string;
  @ApiProperty() uploadedAt!: string;
  @ApiProperty({ nullable: true }) expiresAt!: string | null;
}

export class DocumentResponse extends StandardApiResponse<DocumentSchema> {
  @ApiProperty({ type: DocumentSchema })
  data!: DocumentSchema;
}

export class DocumentListResponse extends StandardApiResponse<DocumentSchema[]> {
  @ApiProperty({ type: DocumentSchema, isArray: true })
  data!: DocumentSchema[];
}

export class DownloadUrlSchema {
  @ApiProperty() url!: string;
  @ApiProperty() expiresIn!: number;
}

export class DownloadUrlResponse extends StandardApiResponse<DownloadUrlSchema> {
  @ApiProperty({ type: DownloadUrlSchema })
  data!: DownloadUrlSchema;
}

export class AccessLogEntrySchema {
  @ApiProperty() id!: string;
  @ApiProperty() docId!: string;
  @ApiProperty({ enum: ["upload", "download"] }) action!: string;
  @ApiProperty() userId!: string;
  @ApiProperty() ip!: string;
  @ApiProperty() at!: string;
}

export class AccessLogListResponse extends StandardApiResponse<AccessLogEntrySchema[]> {
  @ApiProperty({ type: AccessLogEntrySchema, isArray: true })
  data!: AccessLogEntrySchema[];
}

export class UploadedMediaSchema {
  @ApiProperty()
  key!: string;

  @ApiProperty()
  url!: string;

  @ApiProperty()
  filename!: string;

  @ApiProperty()
  contentType!: string;

  @ApiProperty()
  size!: number;
}

export class UploadedMediaResponse extends StandardApiResponse<UploadedMediaSchema> {
  @ApiProperty({ type: UploadedMediaSchema })
  data!: UploadedMediaSchema;
}

export class ComplianceDocumentSchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ nullable: true }) vehicleId!: string | null;
  @ApiProperty() documentType!: string;
  @ApiProperty() documentName!: string;
  @ApiProperty({ nullable: true, description: "Licence or certificate number" }) documentNumber!: string | null;
  @ApiProperty({ nullable: true, description: "Registration of the vehicle the document belongs to" })
  vehicleRegistrationNumber!: string | null;
  @ApiProperty({ nullable: true }) vehiclePlateNumber!: string | null;
  @ApiProperty({ nullable: true }) issueDate!: string | null;
  @ApiProperty({ nullable: true }) expiryDate!: string | null;
  @ApiProperty() reminderDays!: number;
  @ApiProperty({ nullable: true }) fileUrl!: string | null;
  @ApiProperty({ nullable: true }) fileSize!: number | null;
  @ApiProperty({ nullable: true }) notes!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
  @ApiProperty({ enum: ["valid", "expiring", "expired"] })
  status!: "valid" | "expiring" | "expired";
}

export class ComplianceDocumentResponse extends StandardApiResponse<ComplianceDocumentSchema> {
  @ApiProperty({ type: ComplianceDocumentSchema })
  data!: ComplianceDocumentSchema;
}

export class ComplianceDocumentListResponse extends StandardApiResponse<ComplianceDocumentSchema[]> {
  @ApiProperty({ type: ComplianceDocumentSchema, isArray: true })
  data!: ComplianceDocumentSchema[];
}

export class MissingVehiclePaperSchema {
  @ApiProperty() vehicleId!: string;
  @ApiProperty({ enum: ["vehicle_license", "roadworthiness_certificate"] }) documentType!: string;
  @ApiProperty() documentName!: string;
  @ApiProperty({ type: String, nullable: true }) vehicleRegistrationNumber!: string | null;
  @ApiProperty({ type: String, nullable: true }) vehiclePlateNumber!: string | null;
}

export class ComplianceSummarySchema {
  @ApiProperty() total!: number;
  @ApiProperty() valid!: number;
  @ApiProperty() expiringSoon!: number;
  @ApiProperty() expired!: number;
  @ApiProperty({ description: "Required vehicle papers with no document on file" }) missing!: number;
  @ApiProperty({ description: "(valid + expiringSoon) / (total + missing), rounded; 100 when nothing is required or on file" })
  complianceRatePercent!: number;
}

export class MissingVehiclePapersResponse extends StandardApiResponse<MissingVehiclePaperSchema[]> {
  @ApiProperty({ type: MissingVehiclePaperSchema, isArray: true })
  data!: MissingVehiclePaperSchema[];
}

export class ComplianceSummaryResponse extends StandardApiResponse<ComplianceSummarySchema> {
  @ApiProperty({ type: ComplianceSummarySchema })
  data!: ComplianceSummarySchema;
}

export class ComplianceDocumentTypesResponse extends StandardApiResponse<string[]> {
  @ApiProperty({ type: String, isArray: true })
  data!: string[];
}
