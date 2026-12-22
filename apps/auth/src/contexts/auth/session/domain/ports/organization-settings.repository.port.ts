export type ThemedColor = {
  dark: string;
  light: string;
};

export type OrganizationBranding = {
  organizationName: string;
  contactEmail: string | null;
  billingEmail: string | null;
  phoneNumber: string | null;
  address: string | null;
  state?: string | null;
  city?: string | null;
  logoUrl: string | null;
  profilePictureUrl: string | null;
  primaryColor: ThemedColor | null;
  secondaryColor: ThemedColor | null;
  accentColor: ThemedColor | null;
  successColor: ThemedColor | null;
  warningColor: ThemedColor | null;
  destructiveColor: ThemedColor | null;
  sidebarBackground: ThemedColor | null;
  sidebarText: ThemedColor | null;
  sidebarAccent: ThemedColor | null;
};

export type OrganizationDefaults = {
  timezone: string;
  language: string;
  currency: string;
  dateFormat: 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'YYYY-MM-DD';
  weekStartsOn: 'monday' | 'sunday';
};

export type OrganizationSecurity = {
  /** Idle minutes before a session ends; the platform's timeout applies when lower or when this is null. */
  sessionTimeoutMinutes: number | null;
};

export type OrganizationSettings = {
  tenantId: string;
  branding: OrganizationBranding;
  defaults: OrganizationDefaults;
  security: OrganizationSecurity;
};

/** What settings hold until the tenant is named. */
export const UNNAMED_ORGANIZATION = 'Truckmoov Tenant';

export function buildDefaultOrganizationSettings(
  tenantId: string,
): OrganizationSettings {
  return {
    tenantId,
    branding: {
      organizationName: UNNAMED_ORGANIZATION,
      contactEmail: null,
      billingEmail: null,
      phoneNumber: null,
      address: null,
      state: null,
      city: null,
      logoUrl: null,
      profilePictureUrl: null,
      primaryColor: null,
      secondaryColor: null,
      accentColor: null,
      successColor: null,
      warningColor: null,
      destructiveColor: null,
      sidebarBackground: null,
      sidebarText: null,
      sidebarAccent: null,
    },
    defaults: {
      timezone: 'UTC',
      language: 'en',
      // Naira only: an untouched tenant used to report USD, labelling every Naira figure as dollars.
      currency: 'NGN',
      dateFormat: 'YYYY-MM-DD',
      weekStartsOn: 'monday',
    },
    security: { sessionTimeoutMinutes: null },
  };
}

export interface OrganizationSettingsRepository {
  findByTenantId(tenantId: string): Promise<OrganizationSettings | null>;
  save(settings: OrganizationSettings): Promise<void>;
  deleteByTenantId(tenantId: string): Promise<void>;
}

export const ORGANIZATION_SETTINGS_REPOSITORY = Symbol(
  'ORGANIZATION_SETTINGS_REPOSITORY',
);
