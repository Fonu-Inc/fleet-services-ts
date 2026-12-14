import { ApiProperty } from "@nestjs/swagger";
import { StandardApiResponse } from "@shared/openapi";

export class CarrierSchema {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() code!: string;
  @ApiProperty() status!: string;
}

export class DataBundleSchema {
  @ApiProperty() id!: string;
  @ApiProperty() carrierId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() planType!: string;
  @ApiProperty({ nullable: true }) dataAllowanceMb!: number | null;
  @ApiProperty() priceNgn!: number;
  @ApiProperty() status!: string;
}

export class CarrierListResponse extends StandardApiResponse<CarrierSchema[]> {
  @ApiProperty({ type: CarrierSchema, isArray: true })
  data!: CarrierSchema[];
}

export class DataBundleListResponse extends StandardApiResponse<DataBundleSchema[]> {
  @ApiProperty({ type: DataBundleSchema, isArray: true })
  data!: DataBundleSchema[];
}
