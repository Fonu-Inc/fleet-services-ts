import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsOptional, IsString, MaxLength } from 'class-validator';

export class AssignTenantSupportPartnerDto {
  @ApiProperty({ nullable: true, type: String, description: 'Support partner user id; null clears the assignment' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  partnerId!: string | null;
}

export class SetSupportPartnerTenantsDto {
  @ApiProperty({ type: String, isArray: true, description: 'Every customer the partner looks after; customers held by another partner move to this one' })
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  tenantIds!: string[];
}
