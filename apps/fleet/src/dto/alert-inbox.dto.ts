import { ApiPropertyOptional } from "@nestjs/swagger";
import { ArrayMaxSize, IsArray, IsOptional, IsString } from "class-validator";

export class AlertInboxActionDto {
  @ApiPropertyOptional({ type: [String], description: "Alert ids; leave out to act on every alert in the caller's bell" })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  alertIds?: string[];
}
