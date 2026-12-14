import { ApiProperty } from "@nestjs/swagger";
import { StandardApiResponse } from "@shared/openapi";

export class BulkImportSkippedSchema {
  @ApiProperty({ description: "1-based CSV line number" })
  line!: number;

  @ApiProperty()
  message!: string;
}

export class FleetHealthResponse extends StandardApiResponse<{ service: string }> {
  @ApiProperty({ type: "object", properties: { service: { type: "string" } } })
  data!: { service: string };
}

export class MessageResponse extends StandardApiResponse<null> {
  @ApiProperty({ nullable: true, type: "object", additionalProperties: true })
  data!: null;
}

export class AuditEntrySchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ enum: ["job", "vehicle", "driver", "device", "fuel", "alert", "document", "geofence"] })
  entityType!: "job" | "vehicle" | "driver" | "device" | "fuel" | "alert" | "document" | "geofence";
  @ApiProperty() entityId!: string;
  @ApiProperty() action!: string;
  @ApiProperty() actorId!: string;
  @ApiProperty({ type: "object", additionalProperties: true }) metadata!: Record<string, unknown>;
  @ApiProperty() occurredAt!: string;
}

export class AuditEntryListResponse extends StandardApiResponse<AuditEntrySchema[]> {
  @ApiProperty({ type: AuditEntrySchema, isArray: true })
  data!: AuditEntrySchema[];
}
