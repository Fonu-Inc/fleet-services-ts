import { IsIn, IsISO8601, IsNumber, IsObject, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';

const NON_EMPTY = /\S/;

/** What fleet and tracking post; messages arrive as events and the rest is written inside auth. */
export class RecordUsageEventDto {
  @IsIn(['storage', 'servers']) kind!: 'storage' | 'servers';
  @IsString() @Matches(NON_EMPTY) @MaxLength(64) provider!: string;
  @IsISO8601() occurredAt!: string;
  @IsIn(['user', 'system', 'job']) actorType!: 'user' | 'system' | 'job';
  @IsOptional() @IsString() @MaxLength(128) actorId?: string;
  @IsString() @Matches(NON_EMPTY) @MaxLength(64) reasonCode!: string;
  @IsOptional() @IsString() @MaxLength(64) linkedType?: string;
  @IsOptional() @IsString() @MaxLength(1024) linkedId?: string;
  @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(0) units!: number;
  @IsString() @Matches(NON_EMPTY) @MaxLength(24) unitName!: string;
  @IsString() @Matches(NON_EMPTY) @MaxLength(255) sourceId!: string;
  @IsOptional() @IsObject() details?: Record<string, unknown>;
}
