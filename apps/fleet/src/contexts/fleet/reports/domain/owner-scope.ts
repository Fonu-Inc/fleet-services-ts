/**
 * What a limited owner operator may see in a report: their own vehicles and the
 * drivers assigned to them. Null for every caller who sees the whole tenant.
 */
export type OwnerScope = { vehicleIds: ReadonlySet<string>; driverIds: ReadonlySet<string> } | null;

export function vehicleInScope(scope: OwnerScope, vehicleId: string | null | undefined): boolean {
  return scope === null || (!!vehicleId && scope.vehicleIds.has(vehicleId));
}

export function driverInScope(scope: OwnerScope, driverId: string | null | undefined): boolean {
  return scope === null || (!!driverId && scope.driverIds.has(driverId));
}

/** A job counts when either its vehicle or its driver is the operator's, as on the overview. */
export function jobInScope(
  scope: OwnerScope,
  job: { assignedVehicleId: string | null; assignedDriverId: string | null },
): boolean {
  return scope === null || vehicleInScope(scope, job.assignedVehicleId) || driverInScope(scope, job.assignedDriverId);
}
