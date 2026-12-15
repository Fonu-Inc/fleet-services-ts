import type { Vehicle } from "../entities/vehicle.entity";
import type { FleetAssetStatus } from "../../../shared/domain/fleet-status";

export type VehicleFilters = {
  tenantId: string;
  /**
   * Set for an owner operator so a seat inside somebody else's tenant sees only
   * its own vehicles. Never accepted from the request: it is derived from the
   * caller's own identity.
   */
  ownerOperatorId?: string;
  query?: string;
  status?: FleetAssetStatus;
  assigned?: boolean;
  type?: string;
  yearFrom?: number;
  yearTo?: number;
  /** Only these vehicles. */
  ids?: readonly string[];
};

export type VehiclePage = { items: Vehicle[]; total: number };

export type VehicleStatusCounts = {
  total: number;
  active: number;
  inactive: number;
  maintenance: number;
  decommissioned: number;
};

export interface VehicleRepository {
  save(vehicle: Vehicle): Promise<void>;
  findAll(filters: VehicleFilters): Promise<Vehicle[]>;
  /** One page of findAll, filtered and counted in the database. */
  findPage(filters: VehicleFilters, offset: number, limit: number): Promise<VehiclePage>;
  /** Ids only, for callers that need to know what exists and nothing about it. */
  listIdsAndOwnersByTenant(tenantId: string): Promise<Array<{ id: string; ownerOperatorId: string | null }>>;
  /** Counted in the database. An unrecognised status counts as active, as toDomain reads it. */
  countByStatus(tenantId: string, ownerOperatorId?: string): Promise<VehicleStatusCounts>;
  /** Counted in the database, for the plan allowance check. */
  countActiveByTenant(tenantId: string): Promise<number>;
  findById(id: string, tenantId: string): Promise<Vehicle | null>;
  /** The named vehicles this tenant holds, in one query; unknown ids are left out. */
  findByIds(ids: string[], tenantId: string): Promise<Vehicle[]>;
  /** Matches the plate or the registration number. */
  findByPlateNumber(plateNumber: string, tenantId: string): Promise<Vehicle | null>;
  findByAssignedDriverId(driverId: string, tenantId: string): Promise<Vehicle | null>;
  /** All vehicles owned by this operator, for scoping compliance/document views. */
  findAllByOwnerOperatorId(ownerOperatorId: string, tenantId: string): Promise<Vehicle[]>;
  deleteById(id: string, tenantId: string): Promise<void>;
  /** Holds these vehicles back from device requests until their papers clear. */
  requirePapers?(ids: string[], tenantId: string): Promise<void>;
}

export const VEHICLE_REPOSITORY = Symbol("VEHICLE_REPOSITORY");
