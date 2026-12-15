export const VEHICLE_PAPER_TYPES = ["vehicle_license", "proof_of_ownership", "roadworthiness_certificate"] as const;
export type VehiclePaperType = (typeof VEHICLE_PAPER_TYPES)[number];

/**
 * SQL that is true while a vehicle added in the app still waits on its papers: each paper's newest check must have
 * passed, or been let through by an admin, for the plate the vehicle carries now. `vehicle` aliases fleet_vehicles.
 */
export function vehiclePapersPendingSql(vehicle: string): string {
  return `(coalesce(${vehicle}.papers_required, false) and (select count(*) from (
    select distinct on (c.document_type) c.outcome, c.verified_at, c.registration_number from onboarding_vehicle_checks c
    where c.tenant_id = ${vehicle}.tenant_id and c.vehicle_id = ${vehicle}.id
    order by c.document_type, c.created_at desc, c.id desc) latest
    where (latest.outcome = 'passed' or latest.verified_at is not null)
      and latest.registration_number = regexp_replace(upper(${vehicle}.plate_number), '[[:space:]./-]', '', 'g')) < ${VEHICLE_PAPER_TYPES.length})`;
}
