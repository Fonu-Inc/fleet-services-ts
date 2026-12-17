/** What admins see about an installer beyond the installer row: partner, KYC and rating. */
export type InstallerProfile = {
  partner: { id: string; companyName: string } | null;
  /** 'not_started' when the installer has no KYC record. */
  kycStatus: string;
  lga: string | null;
  /** From KYC; the installer row keeps first and last name only. */
  middleName: string | null;
  workingDays: string[];
  timeSlots: string[];
  /** Mean of customer ratings (1-5) on the installer's jobs less the report penalty, one decimal; null with none. */
  averageRating: number | null;
  ratingCount: number;
  /** Reports sent to the installer's device partner. */
  reportCount: number;
};

export interface InstallerProfiles {
  profiles(installerIds: string[]): Promise<Map<string, InstallerProfile>>;
}

export const INSTALLER_PROFILES = Symbol('INSTALLER_PROFILES');

export const EMPTY_INSTALLER_PROFILE: InstallerProfile = {
  partner: null,
  kycStatus: 'not_started',
  lga: null,
  middleName: null,
  workingDays: [],
  timeSlots: [],
  averageRating: null,
  ratingCount: 0,
  reportCount: 0,
};
