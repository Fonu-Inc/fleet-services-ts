import type { Portal } from "@shared/identity";

// The only place permissions are defined. One portal each, so a tenant role can never hold an admin permission.
export type PermissionPortal = Portal;

const TENANT_RESOURCES = {
  organization: "The organisation's users, invites and settings",
  roles: "The organisation's custom roles",
  activity: "The organisation's activity log",
  profile_dispatch: "Dispatcher working hours",
  mailbox: "The shared mailbox",
  support: "Support tickets to Fonu",
  wallet: "The wallet that pays for data bundles and messages, its top-ups and spending limits",
  bundles: "Data bundles for the organisation's SIMs",
  sims: "The organisation's SIM cards",
  onboarding: "Onboarding, KYC documents and the installation booking",
  upgrades: "Requests to change organisation type",
  vehicles: "Vehicles",
  drivers: "Drivers",
  devices: "Tracking devices, their setup and installation",
  tracking: "Live tracking, trips and share links",
  geofences: "Geofences and their alerts",
  alerts: "Alerts",
  dispatch: "Dispatch jobs, routes and job offers",
  aggregator: "Aggregator operators, sub-dispatch and settlements",
  documents: "Documents and compliance",
  maintenance: "Maintenance",
  fuel: "Fuel records and budgets",
  waybills: "Waybills",
  invoicing: "Invoices and invoice settings",
  financials: "Financial reports and configuration",
  reports: "Reports and analytics",
  messaging: "Messaging drivers, the WhatsApp setup, campaigns and the inbox",
} as const;

const ADMIN_RESOURCES = {
  staff: "Platform staff accounts and invites",
  governance: "Tenant roles and scheduled permission removals",
  tenants: "Tenant organisations",
  onboarding_review: "Onboarding applications and KYC review",
  upgrade_review: "Organisation type change requests",
  plans: "Subscription plans and entitlements",
  billing: "Platform billing, wallets and communication rates",
  platform_costs: "What the platform costs Fonu: the usage log, provider invoices and reconciliation",
  devices: "The device catalog and inventory",
  device_requests: "Customers' device provisioning requests and their decisions",
  sims: "SIM stock, batches and requests",
  support: "Support tickets from tenants",
  security: "Security events, IP blocking and auth events",
  settings: "Platform settings, feature flags and reference data",
  integrations: "Third-party integration credentials",
  alerts: "Platform alert settings",
  ai: "AI governance",
  audit: "The platform audit log",
  installers: "Field installers and their invites",
  installations: "Installation jobs and the devices bound to them",
  device_partners: "Device partners, their KYC, models and restocks",
  messaging: "The platform WhatsApp Business number, its templates and its inbox",
  dashboard: "Platform dashboard and health",
} as const;

const INSTALLER_RESOURCES = {
  jobs: "Installation jobs and offers",
  devices: "Devices on installation jobs, their setup and verification",
  support: "Support tickets to Fonu",
  profile: "The account's own profile, KYC, preferences and notifications",
  team: "The partner's installers and their invites",
  models: "The partner's device models",
  stock: "The partner's device stock, requests and waitlist",
} as const;

export type TenantResource = keyof typeof TENANT_RESOURCES;
export type InstallerResource = keyof typeof INSTALLER_RESOURCES;
export type AdminResource = keyof typeof ADMIN_RESOURCES;
export type PermissionAction = "read" | "manage";
export type PermissionKey =
  | `tenant.${TenantResource}.${PermissionAction}`
  | `admin.${AdminResource}.${PermissionAction}`
  | `installer.${InstallerResource}.${PermissionAction}`;

export type PermissionEntry = { key: PermissionKey; portal: PermissionPortal; description: string };

export function tenantPermission(resource: TenantResource, action: PermissionAction): PermissionKey {
  return `tenant.${resource}.${action}`;
}

function entries(portal: PermissionPortal, resources: Record<string, string>): PermissionEntry[] {
  return Object.entries(resources).flatMap(([resource, what]) => [
    { key: `${portal}.${resource}.read` as PermissionKey, portal, description: `See: ${what}` },
    { key: `${portal}.${resource}.manage` as PermissionKey, portal, description: `Change: ${what}` },
  ]);
}

export const PERMISSION_CATALOG: readonly PermissionEntry[] = [
  ...entries("tenant", TENANT_RESOURCES),
  ...entries("admin", ADMIN_RESOURCES),
  ...entries("installer", INSTALLER_RESOURCES),
];

const BY_KEY = new Map(PERMISSION_CATALOG.map((entry) => [entry.key, entry]));

export function isPermission(key: string): key is PermissionKey {
  return BY_KEY.has(key as PermissionKey);
}

export function portalOfPermission(key: PermissionKey): PermissionPortal {
  return BY_KEY.get(key)!.portal;
}

export function permissionsOf(portal: PermissionPortal): PermissionKey[] {
  return PERMISSION_CATALOG.filter((entry) => entry.portal === portal).map((entry) => entry.key);
}
