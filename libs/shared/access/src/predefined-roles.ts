import { isKnownOrganisationType, OWNER_OPERATOR_ORGANISATION_TYPE, ROLE_IDS, Role } from "@shared/rbac";
import { permissionsOf, tenantPermission, type PermissionKey, type PermissionPortal, type TenantResource } from "./catalog";

// Governance decides these bundles; tenants cannot edit them, only add custom roles beside them.
export type PredefinedRole = { portal: PermissionPortal; permissions: readonly PermissionKey[] };

const read = (...resources: TenantResource[]) => resources.map((r) => tenantPermission(r, "read"));
const manage = (...resources: TenantResource[]) => resources.map((r) => tenantPermission(r, "manage"));

const ALL_TENANT = permissionsOf("tenant");
const ALL_ADMIN = permissionsOf("admin");

/** Jobs and drivers: owner operators have neither, only their own vehicles. */
const JOBS_AND_DRIVERS: TenantResource[] = ["drivers", "dispatch", "aggregator", "waybills", "profile_dispatch"];
export const JOBS_AND_DRIVERS_PERMISSIONS: readonly PermissionKey[] = [...read(...JOBS_AND_DRIVERS), ...manage(...JOBS_AND_DRIVERS)];

const OPERATIONS: TenantResource[] = [
  "vehicles", "drivers", "devices", "tracking", "geofences", "alerts", "dispatch",
  "documents", "maintenance", "fuel", "waybills", "messaging", "reports",
];

export const PREDEFINED_ROLES: Readonly<Record<Role, PredefinedRole>> = {
  [Role.SUPER_ADMIN]: { portal: "admin", permissions: ALL_ADMIN },
  [Role.SYSTEM_ADMIN]: {
    portal: "admin",
    permissions: ALL_ADMIN.filter((p) => p !== "admin.staff.manage" && !p.startsWith("admin.governance.")),
  },
  // Staff roles are shared with super admins.
  [Role.GOVERNANCE_OFFICER]: {
    portal: "admin",
    permissions: [
      "admin.governance.read", "admin.governance.manage", "admin.staff.read", "admin.staff.manage",
      "admin.tenants.read", "admin.dashboard.read", "admin.audit.read",
    ],
  },
  [Role.PLATFORM_ADMIN]: {
    portal: "admin",
    permissions: [
      "admin.dashboard.read", "admin.tenants.read", "admin.upgrade_review.read", "admin.upgrade_review.manage",
      "admin.billing.read", "admin.billing.manage", "admin.alerts.read", "admin.alerts.manage",
      "admin.devices.read", "admin.sims.read", "admin.support.read", "admin.support.manage",
      "admin.installers.read", "admin.installers.manage", "admin.installations.read", "admin.installations.manage",
      "admin.device_partners.read", "admin.device_partners.manage",
    ],
  },
  [Role.ORDER_MANAGER]: {
    portal: "admin",
    permissions: [
      "admin.dashboard.read", "admin.tenants.read", "admin.tenants.manage",
      "admin.onboarding_review.read", "admin.onboarding_review.manage", "admin.device_requests.read",
    ],
  },
  [Role.CUSTOMER_SUPPORT_PARTNER]: {
    portal: "admin",
    permissions: ["admin.dashboard.read", "admin.tenants.read", "admin.support.read", "admin.support.manage"],
  },
  [Role.INSTALLER]: {
    portal: "installer",
    permissions: [
      "installer.jobs.read", "installer.jobs.manage", "installer.devices.read", "installer.devices.manage",
      "installer.support.read", "installer.support.manage", "installer.profile.read", "installer.profile.manage",
    ],
  },
  // Watches its installers' jobs; never runs one.
  [Role.DEVICE_PARTNER]: {
    portal: "installer",
    permissions: [
      "installer.jobs.read", "installer.devices.read", "installer.support.read", "installer.support.manage",
      "installer.profile.read", "installer.profile.manage", "installer.team.read", "installer.team.manage",
      "installer.models.read", "installer.models.manage", "installer.stock.read", "installer.stock.manage",
    ],
  },

  [Role.ENTERPRISE_ADMIN]: { portal: "tenant", permissions: ALL_TENANT },
  [Role.AGGREGATOR_ADMIN]: { portal: "tenant", permissions: ALL_TENANT },
  [Role.OWNER_OPERATOR]: {
    portal: "tenant",
    permissions: ALL_TENANT.filter((p) => !JOBS_AND_DRIVERS_PERMISSIONS.includes(p)),
  },

  [Role.OPERATIONS_MANAGER]: {
    portal: "tenant",
    permissions: [
      ...read(...OPERATIONS, "organization", "activity", "aggregator", "invoicing", "financials", "wallet", "bundles", "sims"),
      ...manage(...OPERATIONS, "aggregator"),
    ],
  },
  [Role.DISPATCHER]: {
    portal: "tenant",
    permissions: [
      ...read(
        "vehicles", "drivers", "devices", "tracking", "geofences", "alerts", "dispatch", "documents",
        "waybills", "messaging", "profile_dispatch", "reports", "bundles", "fuel",
      ),
      ...manage("dispatch", "tracking", "alerts", "waybills", "messaging", "profile_dispatch", "documents", "fuel"),
    ],
  },
  [Role.FINANCE_VIEWER]: {
    portal: "tenant",
    permissions: read("invoicing", "financials", "reports", "fuel", "wallet", "bundles", "vehicles", "dispatch", "devices", "waybills"),
  },
};

/** Unknown organisation types, and owner operators outside an owner-operator organisation, get nothing. */
export function hasNoTenantAccess(role: string | undefined, organizationType: string | null | undefined): boolean {
  if (portalOfRole(role ?? "") !== "tenant") return false;
  if (role === Role.OWNER_OPERATOR) return organizationType !== OWNER_OPERATOR_ORGANISATION_TYPE;
  return !!organizationType && !isKnownOrganisationType(organizationType);
}

export function predefinedRole(role: string): PredefinedRole | null {
  return (PREDEFINED_ROLES as Record<string, PredefinedRole>)[role] ?? null;
}

/** The app a role signs in to. Tenant custom roles are not predefined, so anything unknown is tenant. */
export function portalOfRole(role: string): PermissionPortal {
  return predefinedRole(role)?.portal ?? "tenant";
}

/** One account per scope per email; partners are apart from installers though both use the installer app. */
export const ACCOUNT_SCOPES = ["tenant", "admin", "installer", "partner"] as const;
export type AccountScope = (typeof ACCOUNT_SCOPES)[number];

export function accountScopeOfRole(role: string): AccountScope {
  return role === Role.DEVICE_PARTNER ? "partner" : portalOfRole(role);
}

/** Role ids of every scope but tenant, which holds all other roles; auth_users_email_scope_unique uses the same split. */
const roleIdsOf = (scope: AccountScope) =>
  Object.entries(ROLE_IDS).filter(([role]) => accountScopeOfRole(role) === scope).map(([, id]) => id);

export const NON_TENANT_ROLE_IDS: Readonly<Record<Exclude<AccountScope, "tenant">, readonly number[]>> = {
  admin: roleIdsOf("admin"),
  installer: roleIdsOf("installer"),
  partner: roleIdsOf("partner"),
};
