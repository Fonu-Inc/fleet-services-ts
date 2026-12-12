import { PREDEFINED_ROLES, hasNoTenantAccess } from "@shared/access";
import { Permission, Role, hasPermission } from "@shared/rbac";
import { describe, expect, it } from "vitest";
import { withOrganizationGrants } from "../../../apps/auth/src/access-resolver";

describe("Organisation grants", () => {
  const read = ["tenant.bundles.read"] as never[];

  it("lets an owner operator's operations manager buy bundles", () => {
    expect(withOrganizationGrants({ role: "OPERATIONS_MANAGER", customRoleId: null }, read, "owner_operator")).toContain("tenant.bundles.manage");
  });

  it("keeps an enterprise's operations manager, and custom roles, as they are", () => {
    expect(withOrganizationGrants({ role: "OPERATIONS_MANAGER", customRoleId: null }, read, "enterprise")).toEqual(read);
    expect(withOrganizationGrants({ role: "OPERATIONS_MANAGER", customRoleId: null }, read, null)).toEqual(read);
    expect(withOrganizationGrants({ role: "OPERATIONS_MANAGER", customRoleId: "r1" }, read, "owner_operator")).toEqual(read);
  });

  it("lets an owner operator's staff raise and follow support tickets, but not enterprise staff", () => {
    for (const role of ["OPERATIONS_MANAGER", "DISPATCHER", "FINANCE_VIEWER"]) {
      expect(withOrganizationGrants({ role, customRoleId: null }, [], "owner_operator")).toEqual(expect.arrayContaining(["tenant.support.read", "tenant.support.manage"]));
      expect(withOrganizationGrants({ role, customRoleId: null }, [], "enterprise")).toEqual([]);
    }
    expect(withOrganizationGrants({ role: "DISPATCHER", customRoleId: null }, [], "owner_operator")).not.toContain("tenant.bundles.manage");
  });

  it("gives an owner operator outside their own organisation nothing, an unknown type included", () => {
    const all = ["tenant.vehicles.read", "tenant.vehicles.manage", "tenant.bundles.manage", "tenant.roles.manage", "tenant.invoicing.read"] as never[];
    expect(withOrganizationGrants({ role: "OWNER_OPERATOR", customRoleId: null }, all, "owner_operator")).toEqual(all);
    for (const type of ["enterprise", "fleet_provider", "aggregator", null]) {
      expect(withOrganizationGrants({ role: "OWNER_OPERATOR", customRoleId: null }, all, type)).toEqual([]);
      expect(withOrganizationGrants({ role: "OWNER_OPERATOR", customRoleId: "r1" }, all, type)).toEqual([]);
    }
  });

  it("gives nobody in an organisation of any type but owner_operator or enterprise anything", () => {
    const all = ["tenant.vehicles.read", "tenant.drivers.read"] as never[];
    for (const role of ["ENTERPRISE_ADMIN", "OPERATIONS_MANAGER", "DISPATCHER", "FINANCE_VIEWER", "AGGREGATOR_ADMIN"]) {
      expect(withOrganizationGrants({ role, customRoleId: null }, all, "fleet_provider")).toEqual([]);
      expect(withOrganizationGrants({ role, customRoleId: null }, all, "aggregator")).toEqual([]);
      expect(withOrganizationGrants({ role, customRoleId: null }, all, "enterprise")).toEqual(all);
    }
    expect(hasNoTenantAccess("SUPER_ADMIN", null)).toBe(false);
  });

  it("keeps jobs and drivers out of an owner operator's organisation, for every role in it", () => {
    const ops = ["tenant.vehicles.read", "tenant.drivers.read", "tenant.drivers.manage", "tenant.dispatch.read", "tenant.waybills.read"] as never[];
    for (const user of [{ role: "OWNER_OPERATOR", customRoleId: null }, { role: "DISPATCHER", customRoleId: null }, { role: "OPERATIONS_MANAGER", customRoleId: "r1" }]) {
      expect(withOrganizationGrants(user, ops, "owner_operator")).toEqual(expect.arrayContaining(["tenant.vehicles.read"]));
      expect(withOrganizationGrants(user, ops, "owner_operator")).not.toEqual(
        expect.arrayContaining([expect.stringMatching(/^tenant\.(drivers|dispatch|waybills)\./)]),
      );
    }
    expect(withOrganizationGrants({ role: "DISPATCHER", customRoleId: null }, ops, "enterprise")).toEqual(ops);
  });
});

describe("the owner operator role", () => {
  it("has no jobs and no drivers, but keeps vehicles, tracking and its own billing", () => {
    const held = PREDEFINED_ROLES.OWNER_OPERATOR.permissions;
    for (const gone of ["drivers", "dispatch", "aggregator", "waybills", "profile_dispatch"]) {
      expect(held).not.toContain(`tenant.${gone}.read`);
      expect(held).not.toContain(`tenant.${gone}.manage`);
    }
    for (const kept of ["vehicles", "tracking", "alerts", "geofences", "maintenance", "fuel", "invoicing", "wallet"]) {
      expect(held).toContain(`tenant.${kept}.manage`);
    }
  });

  it("can read its own user list but no legacy driver or job permission", () => {
    expect(hasPermission(Role.OWNER_OPERATOR, Permission.USER_READ)).toBe(true);
    expect(hasPermission(Role.OWNER_OPERATOR, Permission.DRIVER_READ)).toBe(false);
    expect(hasPermission(Role.OWNER_OPERATOR, Permission.JOB_READ)).toBe(false);
  });
});
