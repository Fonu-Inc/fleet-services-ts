import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { ListSystemTenantsUseCase } from "../../../apps/auth/src/list-system-tenants.use-case";
import { InMemoryTenantSuspensionRepository } from "../../../apps/auth/src/mikro-tenant-suspension.repository";
import { InMemoryTenantTerminationRepository } from "../../../apps/auth/src/mikro-tenant-termination.repository";

async function listedName(signedUpAs: string, organizationName: string) {
  const admin = { id: "sys1", email: "admin@system", role: "SYSTEM_ADMIN", tenantId: "system", accountStatus: "enabled" };
  const owner = { id: "u1", email: "a@t1.test", role: "OWNER_OPERATOR", tenantId: "t1", accountStatus: "enabled" };
  const onboarding = {
    id: "t1", tenantId: "t1", invitedEmail: owner.email, organizationType: "owner_operator", status: "managed",
    company: { companyName: signedUpAs, organizationType: "owner_operator" }, subscription: {}, simAssignment: {}, features: {}, createdAt: new Date(0),
  };
  const list = new ListSystemTenantsUseCase(
    { persistence: { backend: "in-memory" } } as never,
    { resolveAccessToken: () => ({ id: admin.id }) } as never,
    { findById: async () => admin, findAll: async () => [admin, owner] } as never,
    { listUserActivity: async () => [] } as never,
    { findAll: async () => [onboarding], findByTenantId: async () => onboarding } as never,
    { findByTenantId: async () => ({ branding: { organizationName } }) } as never,
    { findAll: async () => [] } as never,
    new InMemoryTenantTerminationRepository(),
    { findAll: async () => [] } as never,
    { countOverdueByTenant: async () => new Map() } as never,
    new InMemoryTenantSuspensionRepository(),
    { currentPlanCodes: async () => new Map(), currentBillingCycles: async () => new Map() } as never,
    { list: async () => ({ items: [], total: 0 }) } as never,
    { collectedKoboByTenant: async () => new Map() } as never,
  );
  return (await list.list("token", {})).find((tenant) => tenant.id === "t1")?.name;
}

describe("Tenant name in the admin list", () => {
  it("shows the name the tenant has now, not the one it signed up with", async () => {
    expect(await listedName("Owner Operator", "Fisayo Transport")).toBe("Fisayo Transport");
  });

  it("falls back to the sign-up name while the settings are unnamed", async () => {
    expect(await listedName("Fisayo Transport", "Truckmoov Tenant")).toBe("Fisayo Transport");
    expect(await listedName("Fisayo Transport", " ")).toBe("Fisayo Transport");
  });
});
