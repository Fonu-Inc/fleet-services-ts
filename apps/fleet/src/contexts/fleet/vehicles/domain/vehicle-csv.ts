import {
  buildCsvExport,
  buildCsvTemplate,
  parseCsvRecords,
  type CsvColumn,
  type CsvRowError,
} from "@shared/csv";
import { FLEET_ASSET_STATUSES } from "../../shared/domain/fleet-status";
import {
  assertCapacityWithinRange,
  DEFAULT_CAPACITY_UNIT,
  normalizeCapacityUnit,
  VEHICLE_CAPACITY_UNITS,
  VehicleCapacityError,
  type VehicleCapacityUnit,
} from "./vehicle-capacity";
import { FLEET_FUEL_TYPES, MAX_ENGINE_CAPACITY_CC, VEHICLE_PURCHASE_TYPES } from "./entities/vehicle.entity";

export const FLEET_VEHICLE_TYPES = ["truck", "van", "trailer"] as const;

export type VehicleCsvRow = {
  registrationNumber: string;
  plateNumber: string | null;
  vin: string | null;
  make: string | null;
  model: string;
  year: number | null;
  type: string | null;
  fuelType: string | null;
  capacity: number | null;
  capacityUnit: VehicleCapacityUnit;
  status: string | null;
  engineNumber: string | null;
  color: string | null;
  engineCapacityCc: number | null;
  purchaseType: string | null;
};

export type VehicleCsvColumn = CsvColumn;

// One definition drives the downloadable template, the import parser and the
// export. A round trip has to work: what a tenant exports must be importable
// without editing, so these three cannot be allowed to drift apart.
export const VEHICLE_CSV_COLUMNS: readonly VehicleCsvColumn[] = [
  {
    header: "registration_number",
    required: true,
    example: "LAG-234-XY",
    note: "Matches an existing vehicle by registration and updates it; otherwise creates one.",
  },
  {
    header: "plate_number",
    required: false,
    example: "LAG-234-XY",
    note: "Number plate, when it differs from the registration. Defaults to registration_number on a new vehicle.",
  },
  { header: "vin", required: false, example: "WDB9634031L123456", note: "Exactly 17 characters when supplied." },
  { header: "make", required: false, example: "Mercedes-Benz", note: "" },
  { header: "model", required: true, example: "Actros", note: "" },
  { header: "year", required: false, example: "2022", note: "Four digits, 1990 or later." },
  { header: "type", required: false, example: "truck", note: `One of: ${FLEET_VEHICLE_TYPES.join(", ")}.` },
  { header: "fuel_type", required: false, example: "diesel", note: `One of: ${FLEET_FUEL_TYPES.join(", ")}.` },
  { header: "capacity", required: false, example: "30", note: "Load capacity, in capacity_unit." },
  {
    header: "capacity_unit",
    required: false,
    example: "tons",
    note: `One of: ${VEHICLE_CAPACITY_UNITS.join(", ")}. Defaults to ${DEFAULT_CAPACITY_UNIT}.`,
  },
  { header: "status", required: false, example: "active", note: `One of: ${FLEET_ASSET_STATUSES.join(", ")}. Defaults to active.` },
  { header: "engine_number", required: false, example: "OM501LA-123456", note: "" },
  { header: "color", required: false, example: "White", note: "" },
  { header: "engine_capacity_cc", required: false, example: "11946", note: `Engine capacity in cc, 1 to ${MAX_ENGINE_CAPACITY_CC}.` },
  { header: "purchase_type", required: false, example: "new", note: `One of: ${VEHICLE_PURCHASE_TYPES.join(", ")}.` },
];

export class VehicleCsvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VehicleCsvError";
  }
}

export type VehicleCsvParseResult = {
  rows: VehicleCsvRow[];
  errors: CsvRowError[];
};

export function buildVehicleCsvTemplate(): string {
  return buildCsvTemplate(VEHICLE_CSV_COLUMNS);
}

export function buildVehicleCsvExport(vehicles: VehicleCsvRow[]): string {
  return buildCsvExport(
    VEHICLE_CSV_COLUMNS,
    vehicles.map((vehicle) => [
      vehicle.registrationNumber,
      vehicle.plateNumber,
      vehicle.vin,
      vehicle.make,
      vehicle.model,
      vehicle.year,
      vehicle.type,
      vehicle.fuelType,
      vehicle.capacity,
      vehicle.capacityUnit,
      vehicle.status,
      vehicle.engineNumber,
      vehicle.color,
      vehicle.engineCapacityCc,
      vehicle.purchaseType,
    ]),
  );
}

export function parseVehicleCsv(content: string): VehicleCsvParseResult {
  return parseCsvRecords(
    content,
    VEHICLE_CSV_COLUMNS,
    toRow,
    (missing) => new VehicleCsvError(`The CSV is missing required column(s): ${missing.join(", ")}`),
    () => new VehicleCsvError("The CSV file is empty"),
  );
}

function toRow(record: Record<string, string>): VehicleCsvRow {
  // Every problem in the row is reported at once, so one fix-up pass is enough.
  const problems: string[] = [];
  const read = <T>(fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
      return fallback;
    }
  };

  const registrationNumber = record["registration_number"];
  if (!registrationNumber) problems.push("registration_number is required");

  const model = record["model"];
  if (!model) problems.push("model is required");

  const vin = record["vin"] || null;
  if (vin !== null && vin.length !== 17) {
    problems.push("vin must be exactly 17 characters when supplied");
  }

  const year = read(() => optionalNumber(record["year"], "year"), null);
  if (year !== null && (year < 1990 || year > new Date().getFullYear() + 1)) {
    problems.push("year is out of range");
  }

  const type = read(() => optionalEnum(record["type"], FLEET_VEHICLE_TYPES as readonly string[], "type"), null);
  const fuelType = read(() => optionalEnum(record["fuel_type"], FLEET_FUEL_TYPES as readonly string[], "fuel_type"), null);
  const status = read(() => optionalEnum(record["status"], FLEET_ASSET_STATUSES as readonly string[], "status"), null);
  const purchaseType = read(() => optionalEnum(record["purchase_type"], VEHICLE_PURCHASE_TYPES as readonly string[], "purchase_type"), null);
  const engineCapacityCc = read(() => optionalNumber(record["engine_capacity_cc"], "engine_capacity_cc"), null);
  if (engineCapacityCc !== null && (!Number.isInteger(engineCapacityCc) || engineCapacityCc < 1 || engineCapacityCc > MAX_ENGINE_CAPACITY_CC)) {
    problems.push(`engine_capacity_cc must be a whole number between 1 and ${MAX_ENGINE_CAPACITY_CC}`);
  }
  // capacity_tons is still read so files exported before units existed import
  // unchanged, and they meant tons.
  const legacyTons = record["capacity_tons"];
  const capacity = read(() => optionalNumber(record["capacity"] || legacyTons, "capacity"), null);
  let capacityUnit: VehicleCapacityUnit | null;
  try {
    capacityUnit = legacyTons && !record["capacity"]
      ? "tons"
      : normalizeCapacityUnit(record["capacity_unit"]);
  } catch (error) {
    capacityUnit = null;
    problems.push(error instanceof VehicleCapacityError ? error.message : "capacity_unit is invalid");
  }
  if (capacityUnit) read(() => assertCsvCapacity(capacity, capacityUnit), undefined);

  if (problems.length > 0 || !capacityUnit) throw new VehicleCsvError(problems.join("; "));

  return {
    registrationNumber,
    plateNumber: record["plate_number"] || null,
    vin,
    make: record["make"] || null,
    model,
    year,
    type,
    fuelType,
    capacity,
    capacityUnit,
    status,
    engineNumber: record["engine_number"] || null,
    color: record["color"] || null,
    engineCapacityCc,
    purchaseType,
  };
}

// A row over its unit's ceiling is skipped and reported by line, the same as any
// other bad row, instead of failing the whole import.
function assertCsvCapacity(capacity: number | null, unit: VehicleCapacityUnit): void {
  if (capacity === null) return;
  try {
    assertCapacityWithinRange(capacity, unit);
  } catch (error) {
    throw new VehicleCsvError(error instanceof Error ? error.message : "capacity is invalid");
  }
}

function optionalNumber(raw: string | undefined, field: string): number | null {
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) throw new VehicleCsvError(`${field} must be a number`);
  return parsed;
}

function optionalEnum(raw: string | undefined, allowed: readonly string[], field: string): string | null {
  if (!raw) return null;
  const value = raw.toLowerCase();
  if (!allowed.includes(value)) {
    throw new VehicleCsvError(`${field} must be one of: ${allowed.join(", ")}`);
  }
  return value;
}
