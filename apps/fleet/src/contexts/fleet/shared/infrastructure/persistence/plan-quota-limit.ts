import { getFleetOrm, type DbConfig } from "./fleet-orm";

type PlanQuotaResource = "drivers" | "devices";

/**
 * Reads one allowance from the plan entitlements the auth service owns. Same
 * database, so this is a join rather than a network call, and it reads the same
 * `quotas` document the quota check enforces against. Null means unrestricted.
 */
export async function readPlanQuotaLimit(db: DbConfig, tenantId: string, resource: PlanQuotaResource): Promise<number | null> {
  const orm = await getFleetOrm(db);
  const rows = await orm.em.getConnection().execute<Array<Partial<Record<PlanQuotaResource, unknown>>>>(
    `select e.quotas->'${resource}' as ${resource}
       from system_tenant_onboardings o
       join plan_entitlements e
         on e.plan_code = o.subscription->>'planCode'
      where o.tenant_id = ?
      limit 1`,
    [tenantId],
  );
  return toLimit(rows[0]?.[resource]);
}

// The quota document stores either a number or the string "unlimited". No row,
// no plan, and an explicitly unlimited plan all mean do not restrict.
function toLimit(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  const value = typeof raw === "string" ? raw.replace(/^"|"$/g, "") : raw;
  if (value === "unlimited") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
