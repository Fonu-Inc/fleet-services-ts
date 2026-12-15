import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { StandardApiResponse } from "@shared/openapi";
import { PaginationMetaSchema } from "@shared/pagination";
import { VEHICLE_TABS, type VehicleTab } from "../contexts/fleet/vehicles/domain/vehicle-tabs";
import { FLEET_ASSET_STATUSES } from "../contexts/fleet/shared/domain/fleet-status";
import { FLEET_FUEL_TYPES, FLEET_VEHICLE_TYPES, type FleetVehicleType } from "../contexts/fleet/vehicles/domain/entities/vehicle.entity";
import { VehicleGpsDeviceSchema, DeviceSchema } from "./device.schema";
import { DriverSchema } from "./driver.schema";
import { BulkImportSkippedSchema } from "./common.schema";
import { MaintenanceRecordSchema } from "./maintenance.schema";

/** Vehicle record */
export class VehicleSchema {
  @ApiProperty()
  id!: string;
  @ApiProperty()
  registrationNumber!: string;
  @ApiProperty()
  plateNumber!: string;
  @ApiProperty({ nullable: true })
  vin!: string | null;
  @ApiProperty({ nullable: true })
  make!: string | null;
  @ApiProperty()
  model!: string;
  @ApiProperty({ nullable: true })
  year!: number | null;
  @ApiProperty({ enum: FLEET_VEHICLE_TYPES, nullable: true })
  type!: FleetVehicleType | null;
  @ApiPropertyOptional({ enum: FLEET_FUEL_TYPES, nullable: true })
  fuelType?: "diesel" | "petrol" | "ev" | "hybrid" | null;
  @ApiProperty({ nullable: true })
  capacity!: number | null;
  @ApiProperty()
  tenantId!: string;
  @ApiProperty({ enum: FLEET_ASSET_STATUSES })
  status!: "active" | "inactive" | "maintenance" | "decommissioned";
  @ApiProperty({ nullable: true })
  assignedDriverId!: string | null;
  @ApiPropertyOptional({ nullable: true })
  assignedDriverName?: string | null;
  @ApiPropertyOptional({ nullable: true })
  engineNumber?: string | null;
  @ApiPropertyOptional({ nullable: true })
  color?: string | null;
  @ApiPropertyOptional({ nullable: true, description: "Engine capacity in cc" })
  engineCapacityCc?: number | null;
  @ApiPropertyOptional({ enum: ["new", "used"], nullable: true })
  purchaseType?: "new" | "used" | null;
  @ApiPropertyOptional({ nullable: true, description: "Latest fuel level the tracker reported, 0-100" })
  fuelLevelPercent?: number | null;
  @ApiPropertyOptional({ nullable: true, description: "Latest odometer reading the tracker reported, in km" })
  odometerKm?: number | null;
  @ApiPropertyOptional({ description: "When the vehicle was added (ISO 8601)" })
  createdAt?: string;
  @ApiProperty({ type: VehicleGpsDeviceSchema, nullable: true })
  gpsDevice!: VehicleGpsDeviceSchema | null;
  @ApiPropertyOptional({ type: DeviceSchema, isArray: true, description: "Devices attached to this vehicle (Devices tab)" })
  devices?: DeviceSchema[];
  // Lazy () => ref: MaintenanceRecordSchema is declared later in this file,
  // so a direct value reference would hit the temporal dead zone when this
  // decorator evaluates at class-definition time.
  @ApiPropertyOptional({ type: () => MaintenanceRecordSchema, isArray: true, description: "Maintenance history for this vehicle (Maintenance tab)" })
  maintenanceRecords?: MaintenanceRecordSchema[];
  @ApiPropertyOptional({
    type: "array",
    items: {
      type: "object",
      properties: {
        from: { type: "string" },
        to: { type: "string" },
        date: { type: "string" },
        distanceKm: { type: "number" },
        durationMinutes: { type: "number" },
        status: { type: "string" },
      },
    },
  })
  trips?: Array<{ from: string; to: string; date: string; distanceKm: number; durationMinutes: number; status: string }>;
}

export class VehicleResponse extends StandardApiResponse<VehicleSchema> {
  @ApiProperty({ type: VehicleSchema })
  data!: VehicleSchema;
}

export class VehicleListResponse extends StandardApiResponse<VehicleSchema[]> {
  @ApiProperty({ enum: VEHICLE_TABS, description: "The tab this response is for; unknown tabs fall back to vehicles" })
  tab!: VehicleTab;

  @ApiProperty({ type: VehicleSchema, isArray: true })
  data!: VehicleSchema[];

  @ApiPropertyOptional({ type: PaginationMetaSchema, description: "Present when page or limit was sent" })
  meta?: PaginationMetaSchema;
}

export class VehicleSummarySchema {
  @ApiProperty() total!: number;
  @ApiProperty() active!: number;
  @ApiProperty() inactive!: number;
  @ApiProperty() maintenance!: number;
  @ApiProperty() decommissioned!: number;
}

export class VehicleSummaryResponse extends StandardApiResponse<VehicleSummarySchema> {
  @ApiProperty({ type: VehicleSummarySchema })
  data!: VehicleSummarySchema;
}

export class VehicleDriverAssignmentSchema {
  @ApiProperty({ type: VehicleSchema })
  vehicle!: VehicleSchema;

  @ApiProperty({ type: DriverSchema })
  driver!: DriverSchema;
}

export class VehicleDriverAssignmentResponse extends StandardApiResponse<VehicleDriverAssignmentSchema> {
  @ApiProperty({ type: VehicleDriverAssignmentSchema })
  data!: VehicleDriverAssignmentSchema;
}

export class BulkVehicleImportSchema {
  @ApiProperty()
  created!: number;

  @ApiProperty()
  updated!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty({ type: VehicleSchema, isArray: true })
  records!: VehicleSchema[];
  @ApiProperty({ type: BulkImportSkippedSchema, isArray: true, description: "Rows that were not imported" })
  skipped!: BulkImportSkippedSchema[];
}

export class BulkVehicleImportResponse extends StandardApiResponse<BulkVehicleImportSchema> {
  @ApiProperty({ type: BulkVehicleImportSchema })
  data!: BulkVehicleImportSchema;
}

export class VehicleHealthSchema {
  @ApiProperty()
  vehicleId!: string;

  @ApiProperty()
  plateNumber!: string;

  @ApiProperty()
  model!: string;

  @ApiProperty({ nullable: true })
  assignedDriverId!: string | null;

  @ApiProperty({ nullable: true })
  deviceId!: string | null;

  @ApiProperty({ nullable: true })
  lastSeen!: number | null;

  @ApiProperty()
  healthy!: boolean;
}

export class VehicleHealthListResponse extends StandardApiResponse<VehicleHealthSchema[]> {
  @ApiProperty({ type: VehicleHealthSchema, isArray: true })
  data!: VehicleHealthSchema[];
}

export class VehicleHealthResponse extends StandardApiResponse<VehicleHealthSchema> {
  @ApiProperty({ type: VehicleHealthSchema })
  data!: VehicleHealthSchema;
}

export class NearestVehicleSchema {
  @ApiProperty()
  vehicleId!: string;

  @ApiProperty()
  plateNumber!: string;

  @ApiProperty()
  model!: string;

  @ApiProperty({ nullable: true })
  assignedDriverId!: string | null;

  @ApiProperty()
  lat!: number;

  @ApiProperty()
  lng!: number;

  @ApiProperty()
  distanceKm!: number;
}

export class NearestVehicleListResponse extends StandardApiResponse<NearestVehicleSchema[]> {
  @ApiProperty({ type: NearestVehicleSchema, isArray: true })
  data!: NearestVehicleSchema[];
}

export class VehicleSafetyRadarSchema {
  @ApiProperty({ type: Number, nullable: true, description: "Average braking score (0-100); null when no driver event was scored in the period" })
  braking!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: "Average acceleration score (0-100); null when no driver event was scored in the period" })
  acceleration!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: "Average speed-control score (0-100); null when no driver event was scored in the period" })
  speedControl!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: "Average cornering score (0-100); null when no driver event was scored in the period" })
  cornering!: number | null;

  @ApiProperty()
  periodDays!: number;
}

export class VehicleSafetyRadarResponse extends StandardApiResponse<VehicleSafetyRadarSchema> {
  @ApiProperty({ type: VehicleSafetyRadarSchema })
  data!: VehicleSafetyRadarSchema;
}
