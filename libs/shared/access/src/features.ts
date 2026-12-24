import { tenantPermission, type PermissionKey, type TenantResource } from "./catalog";

export const ROOT_FEATURES = ["owner_operator", "enterprise"] as const;
export type RootFeature = (typeof ROOT_FEATURES)[number];

export type FeatureDefinition = {
  key: string;
  name: string;
  description: string;
  parents: readonly string[];
  /** Tenant permission resources that only work while this feature is on. */
  resources?: readonly TenantResource[];
  /** Switching the feature off removes only the manage permissions: what exists stays visible, nothing can be changed. */
  readWhileOff?: boolean;
  /** Not a tenant feature: a switch for the whole platform, outside both account types. */
  platform?: boolean;
  /** Platform switches that must also be on, whatever the tree says. */
  requires?: readonly string[];
  /** Seeded off. */
  defaultOff?: boolean;
};

const BOTH = ["owner_operator", "enterprise"] as const;
const OO = ["owner_operator"] as const;
const ENT = ["enterprise"] as const;

export const FEATURE_CATALOG: readonly FeatureDefinition[] = [
  { key: "owner_operator", name: "Owner operators", description: "Owner operator accounts on every portal and the mobile app.", parents: [] },
  { key: "enterprise", name: "Enterprise", description: "Enterprise accounts on every portal and the mobile app.", parents: [] },
  { key: "vehicles", name: "Vehicles", description: "Vehicle list, insights, trips, violations and compliance.", parents: BOTH, resources: ["vehicles"] },
  { key: "live_tracking", name: "Live tracking", description: "Live map, trip playback and share links.", parents: BOTH, resources: ["tracking"] },
  { key: "geofences", name: "Geofences", description: "Zones and zone alerts.", parents: BOTH, resources: ["geofences"], readWhileOff: true },
  { key: "alerts", name: "Alerts", description: "Alert feed and alert rules.", parents: BOTH, resources: ["alerts"] },
  { key: "devices", name: "Devices", description: "Devices, device requests and installation booking.", parents: BOTH, resources: ["devices"] },
  { key: "sims_bundles", name: "SIMs and bundles", description: "IoT SIMs and M2M data bundles.", parents: BOTH, resources: ["sims", "bundles"] },
  { key: "wallet_billing", name: "Wallet and billing", description: "Wallet, subscription billing and invoices.", parents: BOTH, resources: ["wallet", "invoicing"] },
  { key: "maintenance", name: "Maintenance", description: "Maintenance schedules and settings.", parents: BOTH, resources: ["maintenance"] },
  { key: "reports", name: "Reports", description: "Reports.", parents: BOTH, resources: ["reports"] },
  { key: "analytics", name: "Analytics", description: "Compliance audit and fleet utilisation analytics.", parents: BOTH },
  { key: "storage_documents", name: "Storage and documents", description: "File storage and documents.", parents: BOTH, resources: ["documents"] },
  { key: "support", name: "Support", description: "Support tickets to Fonu.", parents: BOTH, resources: ["support"] },
  { key: "activity_log", name: "Activity log", description: "The organisation's audit log.", parents: BOTH, resources: ["activity"] },
  { key: "notification_preferences", name: "Notification preferences", description: "Notification channel and event settings.", parents: BOTH },
  { key: "operations_overview", name: "Operations overview", description: "Operations manager overview, safety analytics and installation page.", parents: ENT },
  { key: "messaging", name: "Messaging", description: "WhatsApp setup, messaging centre, inbox, campaigns and the shared mailbox.", parents: BOTH, resources: ["messaging", "mailbox"] },
  { key: "driver_insights", name: "Driver insights", description: "The owner operator's own driving insights.", parents: OO },
  { key: "upgrade_to_enterprise", name: "Upgrade to enterprise", description: "Requests to change organisation type.", parents: OO, resources: ["upgrades"] },
  { key: "dispatch_jobs", name: "Dispatch and jobs", description: "Shipments, job offers and routes.", parents: ENT, resources: ["dispatch", "profile_dispatch"] },
  { key: "drivers", name: "Drivers", description: "Drivers and driver fatigue.", parents: ENT, resources: ["drivers"] },
  { key: "team_roles", name: "Team and roles", description: "Users, invites and custom roles.", parents: ENT, resources: ["roles"] },
  { key: "fleet_groups", name: "Fleet groups", description: "Fleets as groups of vehicles.", parents: ENT },
  { key: "fuel", name: "Fuel", description: "Fuel records, budgets and fuel analytics.", parents: ENT, resources: ["fuel"] },
  { key: "financials", name: "Financials", description: "Profit and loss and fleet financials.", parents: ENT, resources: ["financials"] },
  { key: "aggregator", name: "Aggregator", description: "Logistic overview, sub-dispatch, payouts, settlements and sustainability.", parents: ENT, resources: ["aggregator"] },
  { key: "integrations_api", name: "Integrations and API", description: "Integrations and API access.", parents: ENT },
  { key: "kyc", name: "KYC checks", description: "Every KYC check: owner operator and enterprise onboarding, device partners and installers. Off passes everyone unchecked.", parents: [], platform: true },
  { key: "kyc_owner_operator", name: "Owner operator KYC", description: "ID card, liveness, registry and vehicle paper checks when an owner operator applies. Off passes them unchecked.", parents: OO, requires: ["kyc"] },
  { key: "kyc_enterprise", name: "Enterprise KYC", description: "Company registry and vehicle paper checks when an enterprise applies. Off passes them unchecked.", parents: ENT, requires: ["kyc"] },
  { key: "kyc_device_partners", name: "Partner and installer KYC", description: "KYC for device partners and installers in the installer portal, liveness included. Off passes them unchecked.", parents: [], platform: true, requires: ["kyc"] },
  { key: "duplicate_vehicle_checks", name: "Duplicate vehicle and document checks", description: "Refuses a plate added twice to one application and a document file already used on another application. ID numbers, CAC, TIN and company names stay unique either way.", parents: [], platform: true },
  { key: "block_disposable_emails", name: "Block disposable emails", description: "Refuses temporary and throwaway email addresses on applications and billing emails.", parents: [], platform: true },
  { key: "block_plus_emails", name: "Block plus-alias emails", description: "Refuses email addresses with a \"+\" alias, such as name+test@example.com, on applications and billing emails. Off outside production.", parents: [], platform: true, defaultOff: true },
  { key: "invites", name: "Invites", description: "Every invite on the platform. Off stops all of them.", parents: [], platform: true },
  { key: "invites_enterprise", name: "Enterprise team invites", description: "Enterprise admins inviting their staff.", parents: ENT, requires: ["invites"] },
  { key: "invites_owner_operator", name: "Owner operator invites", description: "Owner operators inviting other users. An owner operator organisation is one person today.", parents: OO, requires: ["invites"], defaultOff: true },
  { key: "invites_partners", name: "Partner invites", description: "Platform admins inviting device partners.", parents: ["invites"] },
  { key: "invites_installers", name: "Installer invites", description: "Device partners and platform admins inviting installers.", parents: ["invites"] },
  { key: "invites_admins", name: "Admin invites", description: "Platform admins inviting other back-office admins.", parents: ["invites"] },
  { key: "enable_predictive_maintenance", name: "Predictive Maintenance", description: "Early maintenance signals and predictive maintenance workflows.", parents: ["maintenance"] },
  { key: "enable_maintenance_workflows", name: "Maintenance Workflows", description: "Maintenance scheduling, reminders and service workflow screens.", parents: ["maintenance"] },
  { key: "enable_fuel_efficiency_insights", name: "Fuel Efficiency Insights", description: "Fuel usage benchmarking and efficiency insights for fleets.", parents: ["fuel"] },
  { key: "enable_ai_route_optimization", name: "AI Route Optimization", description: "AI-assisted dispatch route optimisation recommendations.", parents: ["dispatch_jobs"] },
  { key: "enable_multi_stakeholder_model", name: "Multi-Stakeholder Model", description: "Multi-stakeholder tenant structures.", parents: ["aggregator"] },
];

export type FeatureFlagState = {
  featureKey: string;
  parentKeys: readonly string[];
  planCodes: readonly string[] | null;
  isEnabled: boolean;
  rolloutPercentage: number;
};

export type FeatureSubject = { tenantId: string; organizationType: string | null; planCode: string | null };

export function isRootFeature(key: string | null | undefined): key is RootFeature {
  return !!key && (ROOT_FEATURES as readonly string[]).includes(key);
}

/** FNV-1a 32-bit; Go uses the same so a tenant lands in the same bucket everywhere. */
export function rolloutBucket(featureKey: string, tenantId: string): number {
  let hash = 0x811c9dc5;
  for (const byte of Buffer.from(`${featureKey}:${tenantId}`, "utf8")) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 100;
}

const REQUIRES = new Map(FEATURE_CATALOG.filter((f) => f.requires).map((f) => [f.key, f.requires!]));

/** Platform switches a feature needs besides its parents. */
export function requiredSwitches(featureKey: string): readonly string[] {
  return REQUIRES.get(featureKey) ?? [];
}

/** The keys switched on for one tenant. A key not under the tenant's account type is never on. */
export function evaluateFeatures(flags: readonly FeatureFlagState[], subject: FeatureSubject): Set<string> {
  const byKey = new Map(flags.map((flag) => [flag.featureKey, flag]));
  const memo = new Map<string, boolean>();
  const root = isRootFeature(subject.organizationType) ? subject.organizationType : null;

  const own = (flag: FeatureFlagState) =>
    flag.isEnabled &&
    (REQUIRES.get(flag.featureKey) ?? []).every((key) => byKey.get(key)?.isEnabled === true) &&
    (!flag.planCodes || flag.planCodes.length === 0 || (!!subject.planCode && flag.planCodes.includes(subject.planCode))) &&
    (flag.rolloutPercentage >= 100 || rolloutBucket(flag.featureKey, subject.tenantId) < flag.rolloutPercentage);

  const on = (key: string, trail: Set<string>): boolean => {
    const known = memo.get(key);
    if (known !== undefined) return known;
    const flag = byKey.get(key);
    let result = false;
    if (flag && !trail.has(key) && root) {
      if (flag.parentKeys.length === 0) {
        result = key === root && own(flag);
      } else {
        const next = new Set(trail).add(key);
        result = own(flag) && flag.parentKeys.some((parent) => on(parent, next));
      }
    }
    memo.set(key, result);
    return result;
  };

  return new Set(flags.map((flag) => flag.featureKey).filter((key) => on(key, new Set())));
}

/** Permissions whose feature sits under this account type and is off; other features remove nothing. */
export function permissionsSwitchedOff(
  flags: readonly FeatureFlagState[],
  enabled: ReadonlySet<string>,
  organizationType: string | null,
): Set<PermissionKey> {
  const byKey = new Map(flags.map((flag) => [flag.featureKey, flag]));
  const underRoot = (key: string, trail = new Set<string>()): boolean => {
    const flag = byKey.get(key);
    if (!flag || trail.has(key)) return false;
    if (flag.parentKeys.length === 0) return key === organizationType;
    return flag.parentKeys.some((parent) => underRoot(parent, new Set(trail).add(key)));
  };
  const off = new Set<PermissionKey>();
  for (const feature of FEATURE_CATALOG) {
    if (!feature.resources || enabled.has(feature.key) || !underRoot(feature.key)) continue;
    for (const resource of feature.resources) {
      if (!feature.readWhileOff) off.add(tenantPermission(resource, "read"));
      off.add(tenantPermission(resource, "manage"));
    }
  }
  return off;
}

/** Every tenant permission that belongs to a feature: none of them is usable while the caller's features are unknown. */
export function featureGatedPermissions(): Set<PermissionKey> {
  const gated = new Set<PermissionKey>();
  for (const feature of FEATURE_CATALOG) {
    for (const resource of feature.resources ?? []) {
      gated.add(tenantPermission(resource, "read"));
      gated.add(tenantPermission(resource, "manage"));
    }
  }
  return gated;
}
