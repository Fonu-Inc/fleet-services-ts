import type {
  InstallerAvailability,
  InstallerCapability,
  InstallerNotificationPreferences,
  InstallerStatus,
} from './installer';
import type { InstallerDisplayPreferences, InstallerSetAvailability, WorkSchedule } from './installer-preferences';

export type StoredInstaller = {
  id: string;
  /** The installer's own sign-in, set when the invite is accepted. */
  userId: string | null;
  /** The device partner who runs this installer; null for installers who predate partners. */
  partnerId: string | null;
  code: string;
  firstName: string;
  lastName: string;
  /** Always firstName and lastName joined; kept for the customer screens. */
  fullName: string;
  email: string;
  phoneNumber: string;
  team: string;
  state: string | null;
  city: string | null;
  /** Local government area, set by the installer on their profile. */
  lga?: string | null;
  /** The states they work in; assignment matches on these. */
  serviceAreas: string[];
  capabilities: InstallerCapability[];
  photoKey: string | null;
  notificationPreferences: InstallerNotificationPreferences | null;
  displayPreferences: Partial<InstallerDisplayPreferences> | null;
  /** Online or offline, switched only by the installer through setAvailability; save() never writes it. */
  availability: InstallerSetAvailability;
  /** Null until they first switch. */
  availabilityChangedAt: Date | null;
  status: InstallerStatus;
  maxActiveJobs: number;
  lastActivityAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** An installer weighed for a job, with the schedule their partner set. */
export type InstallerCandidate = StoredInstaller & { schedule?: WorkSchedule | null };

export type AvailabilityChange = {
  id: string;
  installerId: string;
  availability: InstallerSetAvailability;
  changedAt: Date;
  changedBy: { id: string; name: string; role: string };
};

export type InstallerFilters = {
  search?: string;
  status?: InstallerStatus;
  partnerId?: string;
  /** 'not_started' matches installers with no KYC record. */
  kycStatus?: string;
  availability?: InstallerAvailability;
  /** The capacity availability is judged against when the platform overrides each installer's own. */
  capacity?: number;
  createdFrom?: Date;
  createdTo?: Date;
  lastActivityFrom?: Date;
  lastActivityTo?: Date;
};
export type InstallerPageRequest = { page: number; limit: number };
export type InstallerPage = { items: StoredInstaller[]; total: number };

export interface InstallerRepository {
  save(installer: StoredInstaller): Promise<void>;
  /** Switches the installer and logs it in one write; false, with nothing logged, when they already had that status. */
  setAvailability(change: AvailabilityChange): Promise<boolean>;
  /** Newest first. */
  availabilityHistory(installerId: string, page: InstallerPageRequest): Promise<{ items: AvailabilityChange[]; total: number }>;
  findById(id: string): Promise<StoredInstaller | null>;
  findByEmail(email: string): Promise<StoredInstaller | null>;
  findByUserId(userId: string): Promise<StoredInstaller | null>;
  /** findByUserId that may be a few seconds old, for read-only callers; never read-then-save from it. */
  findByUserIdCached(userId: string): Promise<StoredInstaller | null>;
  findActive(): Promise<StoredInstaller[]>;
  /** Newest first; search covers name, code, email and service areas. */
  list(filters: InstallerFilters, page: InstallerPageRequest): Promise<InstallerPage>;
  countByStatus(partnerId?: string): Promise<Record<InstallerStatus, number>>;
  nextCode(): Promise<string>;
}

export const INSTALLER_REPOSITORY = Symbol('INSTALLER_REPOSITORY');
