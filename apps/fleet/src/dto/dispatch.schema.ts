import { ApiProperty } from "@nestjs/swagger";
import { StandardApiResponse } from "@shared/openapi";
import { VehicleSchema } from "./vehicle.schema";
import { DriverSchema } from "./driver.schema";

export class DispatchSearchSchema {
  @ApiProperty({ type: VehicleSchema, isArray: true })
  vehicles!: VehicleSchema[];

  @ApiProperty({ type: DriverSchema, isArray: true })
  drivers!: DriverSchema[];
}

export class DispatchSearchResponse extends StandardApiResponse<DispatchSearchSchema> {
  @ApiProperty({ type: DispatchSearchSchema })
  data!: DispatchSearchSchema;
}

export class RecommendedVehicleSchema {
  @ApiProperty() id!: string;
  @ApiProperty() plateNumber!: string;
  @ApiProperty({ nullable: true }) type!: string | null;
  @ApiProperty({ nullable: true }) capacity!: number | null;
  @ApiProperty() status!: string;
}

export class RecommendedDriverSchema {
  @ApiProperty() driverId!: string;
  @ApiProperty() driverName!: string;
  @ApiProperty({ nullable: true }) phone!: string | null;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true }) assignedVehicleId!: string | null;
  @ApiProperty({ type: RecommendedVehicleSchema, nullable: true }) vehicle!: RecommendedVehicleSchema | null;
  @ApiProperty({ type: Number, nullable: true, description: "Behaviour score over the last 30 days, same as the roster; null when unscored" }) behaviorScore!: number | null;
  @ApiProperty({ description: "Assigned jobs that were delivered, same as the roster" }) completedTrips!: number;
  @ApiProperty({ nullable: true }) licenseExpiryDate!: string | null;
  @ApiProperty({ description: "False when the driver cannot take a job now: licence expired, on an active job or offline" }) available!: boolean;
  @ApiProperty({ nullable: true }) unavailableReason!: string | null;
  @ApiProperty() score!: number;
  @ApiProperty({ nullable: true }) distanceKm!: number | null;
  @ApiProperty({ type: String, isArray: true }) reasons!: string[];
}

export class RecommendDriversResponse extends StandardApiResponse<RecommendedDriverSchema[]> {
  @ApiProperty({ type: RecommendedDriverSchema, isArray: true })
  data!: RecommendedDriverSchema[];
}

export class RecommendedVehicleRankSchema {
  @ApiProperty() vehicleId!: string;
  @ApiProperty() plateNumber!: string;
  @ApiProperty({ nullable: true }) make!: string | null;
  @ApiProperty() model!: string;
  @ApiProperty({ nullable: true }) year!: number | null;
  @ApiProperty({ nullable: true }) type!: string | null;
  @ApiProperty({ nullable: true }) fuelType!: string | null;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true }) capacityWeightKg!: number | null;
  @ApiProperty({ nullable: true }) capacityVolumeM3!: number | null;
  @ApiProperty({ description: "False when the vehicle cannot take a job now: on an active job, in the workshop or not active" }) available!: boolean;
  @ApiProperty({ nullable: true }) unavailableReason!: string | null;
  @ApiProperty({ description: "0-100, higher is a better fit" }) score!: number;
  @ApiProperty({ nullable: true }) distanceKm!: number | null;
  @ApiProperty({ type: String, isArray: true }) reasons!: string[];
}

export class RecommendVehiclesResponse extends StandardApiResponse<RecommendedVehicleRankSchema[]> {
  @ApiProperty({ type: RecommendedVehicleRankSchema, isArray: true })
  data!: RecommendedVehicleRankSchema[];
}

export class DispatchEligibilitySchema {
  @ApiProperty() eligible!: boolean;
  @ApiProperty({ nullable: true, type: String }) blockReason!: string | null;
  @ApiProperty({ type: String, isArray: true }) warnings!: string[];
  @ApiProperty() overdueCount!: number;
  @ApiProperty() dueCount!: number;
}

export class DispatchEligibilityResponse extends StandardApiResponse<DispatchEligibilitySchema> {
  @ApiProperty({ type: DispatchEligibilitySchema })
  data!: DispatchEligibilitySchema;
}
