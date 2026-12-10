import { ApiProperty } from '@nestjs/swagger';
import { StandardApiResponse } from '@shared/openapi';

export class KycStorageUsageSchema {
  @ApiProperty() files!: number;
  @ApiProperty() bytes!: number;
}

export class TenantStorageCategorySchema {
  @ApiProperty({ enum: ['pod', 'waybill', 'compliance', 'kyc', 'other'] })
  key!: 'pod' | 'waybill' | 'compliance' | 'kyc' | 'other';

  @ApiProperty({ type: Number, nullable: true, description: 'Null when not counted per file (other) or fleet is unreachable' })
  files!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: 'Null when fleet is unreachable' })
  bytes!: number | null;

  @ApiProperty({ description: 'Files stored before sizes were recorded, not included in bytes' })
  unsizedFiles!: number;
}

export class TenantStorageUsageSchema {
  @ApiProperty({ description: 'Bytes counted against the plan, across every source of tenant files' })
  usedBytes!: number;

  @ApiProperty({ description: 'Bytes the upload check refuses new files against; decides whether uploads are blocked' })
  enforcedUsedBytes!: number;

  @ApiProperty({ type: String, nullable: true })
  planName!: string | null;

  @ApiProperty({ type: Number, nullable: true, description: 'Plan storage limit in bytes; null when the plan sets none' })
  limitBytes!: number | null;

  @ApiProperty({ type: KycStorageUsageSchema })
  kyc!: KycStorageUsageSchema;

  @ApiProperty({ type: [TenantStorageCategorySchema], description: 'Every category; their bytes add up to usedBytes' })
  categories!: TenantStorageCategorySchema[];
}

export class TenantStorageUsageResponse extends StandardApiResponse<TenantStorageUsageSchema> {
  @ApiProperty({ type: TenantStorageUsageSchema })
  data!: TenantStorageUsageSchema;
}
