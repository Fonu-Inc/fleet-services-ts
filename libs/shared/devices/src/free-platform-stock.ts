/** Mirrors fleet's isHealthyStock over the system tenant's units. */
export function freePlatformStockSql(alias?: 'd'): string {
  const column = (name: string) => alias ? `${alias}.${name}` : name;
  return `${column('tenant_id')} = ? and ${column('vehicle_id')} is null and ${column('hold_cause')} is null and ${column('lifecycle_status')} not in ('faulty', 'suspended', 'decommissioned')`;
}
