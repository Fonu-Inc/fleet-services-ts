import { GUEST_OWNER_OPERATOR_PERMISSIONS } from "@shared/access";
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

  it("limits an owner operator inside another organisation to operations, and leaves their own organisation whole", () => {
    const all = ["tenant.vehicles.read", "tenant.vehicles.manage", "tenant.bundles.manage", "tenant.roles.manage", "tenant.invoicing.read"] as never[];
    expect(withOrganizationGrants({ role: "OWNER_OPERATOR", customRoleId: null }, all, "enterprise")).toEqual(["tenant.vehicles.read", "tenant.vehicles.manage"]);
    expect(withOrganizationGrants({ role: "OWNER_OPERATOR", customRoleId: null }, all, "owner_operator")).toEqual(all);
    expect(withOrganizationGrants({ role: "OWNER_OPERATOR", customRoleId: null }, all, "fleet_provider")).toEqual(all);
    expect(withOrganizationGrants({ role: "OWNER_OPERATOR", customRoleId: null }, all, null)).toEqual(all);
  });
});

describe("an owner operator's own user list", () => {
  it("is readable by the head of the organisation, never by a guest", () => {
    expect(hasPermission(Role.OWNER_OPERATOR, Permission.USER_READ)).toBe(true);
    expect(GUEST_OWNER_OPERATOR_PERMISSIONS).not.toContain("tenant.organization.read");
  });
});
