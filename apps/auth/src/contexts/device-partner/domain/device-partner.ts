import type { DisplayLanguage } from '@auth/installation/domain/installer-preferences';
import { hasTypedIpv4, purposeOf, type CommandPurpose } from '@shared/devices';

export const DEVICE_PARTNER_STATUSES = ['invited', 'active', 'suspended', 'terminated'] as const;
export type DevicePartnerStatus = (typeof DEVICE_PARTNER_STATUSES)[number];

export type DevicePartnerProfile = {
  supportEmail?: string | null;
  supportPhone?: string | null;
  address?: string | null;
  state?: string | null;
  city?: string | null;
  lga?: string | null;
  logoKey?: string | null;
  sessionTimeoutMinutes?: number;
  notificationPreferences?: Partial<Record<PartnerNotificationPreference, boolean>>;
  displayPreferences?: { timezone?: string; language?: DisplayLanguage };
  /** Bell items read: everything up to `before`, and these ids after it. */
  notificationReads?: { before: string | null; ids: string[] };
  /** Notifications up to here have gone out in an email digest. */
  notificationsEmailedAt?: string;
};

export const PARTNER_NOTIFICATION_PREFERENCES = [
  'modelDecisions', 'deviceRequests', 'lowStock', 'stockWaitlist', 'newInstallations', 'requiresAttention', 'installationIssues',
  'installationsCompleted', 'installerVerification', 'offerResponses', 'support', 'email', 'inPlatform',
] as const;
export type PartnerNotificationPreference = (typeof PARTNER_NOTIFICATION_PREFERENCES)[number];
export const SESSION_TIMEOUT_MINUTES = [15, 30, 60, 120, 240, 480] as const;

export type DevicePartnerBranding = Record<string, string>;

export type StoredDevicePartner = {
  id: string;
  userId: string | null;
  companyName: string;
  contactName: string;
  email: string;
  phoneNumber: string;
  status: DevicePartnerStatus;
  profile: DevicePartnerProfile;
  branding: DevicePartnerBranding | null;
  invitedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/** A saved command; purpose says which setup step or action it is. */
export type PartnerModelCommand = { name: string; command: string; purpose: CommandPurpose; description?: string };

/** draft: saved by the partner and not sent for approval; FleetPro admin does not see it. */
export const PARTNER_MODEL_STATUSES = ['draft', 'waiting', 'approved', 'rejected'] as const;
export type PartnerModelStatus = (typeof PARTNER_MODEL_STATUSES)[number];

export const PARTNER_MODEL_FEATURES = [
  'obd', 'fuel_monitoring', 'sos', 'immobiliser', 'can_bus', 'temperature_sensor', 'bluetooth',
] as const;
export type PartnerModelFeature = (typeof PARTNER_MODEL_FEATURES)[number];

/** The fields an approved model can change, waiting for approval as its next version. */
export type PartnerModelRevision = {
  version: number;
  wiringNotes: string | null;
  commands: PartnerModelCommand[];
  setupSequence: string[];
  smsPasswordEnc: string | null;
  submittedAt: string;
};

export type StoredPartnerModel = {
  id: string;
  partnerId: string;
  catalogId: string | null;
  brand: string;
  manufacturer: string;
  model: string;
  deviceType: string;
  features: PartnerModelFeature[];
  photoKeys: string[];
  wiringNotes: string | null;
  commands: PartnerModelCommand[];
  setupSequence: string[];
  /** A unit of this model, so admin can check it on the platform before approving. */
  sampleImei: string | null;
  /** Starts at 1; goes up each time admin approves a revision. */
  version: number;
  /** Encrypted with SecretCipherService; never returned by the API. */
  smsPasswordEnc: string | null;
  /** An edit to an approved model, waiting for admin approval. The live fields above stay in use until then. */
  pendingRevision: PartnerModelRevision | null;
  /** Why admin turned down the last revision; cleared by the next one. */
  revisionRejectionReason: string | null;
  status: PartnerModelStatus;
  rejectionReason: string | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export const RESTOCK_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type RestockStatus = (typeof RESTOCK_STATUSES)[number];

export type StoredRestock = {
  id: string;
  partnerId: string;
  partnerModelId: string;
  imei: string;
  status: RestockStatus;
  rejectionReason: string | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
};

/** Answers exactly like a missing route or record: the partner layer is never revealed. */
export class DevicePartnerNotFoundError extends Error {
  constructor(message = 'Not found') {
    super(message);
    this.name = 'DevicePartnerNotFoundError';
  }
}

export class DevicePartnerStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DevicePartnerStateError';
  }
}

/** Why a saved command list is refused: a typed IP address, where {server_address} belongs. Null when none has one. */
export function typedIpProblem(commands: { name: string; command: string }[]): string | null {
  const found = commands.find((c) => hasTypedIpv4(c.command));
  return found ? `Command "${found.name}" contains a typed IP address. Use {server_address} instead.` : null;
}

/** Why a command list is refused when the model has no SMS password: a command uses {password}. Null otherwise. */
export function passwordProblem(commands: { command: string }[], hasSmsPassword: boolean): string | null {
  if (hasSmsPassword) return null;
  const found = commands.map((c) => /\{(password|sms_password)\}/i.exec(c.command)).find(Boolean);
  return found ? `This command uses {${found[1]!.toLowerCase()}} but the model has no SMS password` : null;
}

/** Saved commands as read back: a row from before purposes gets the inferred one. */
export function withPurposes(value: unknown): PartnerModelCommand[] {
  const list = Array.isArray(value) ? (value as Array<{ name: string; command: string; purpose?: unknown; description?: string }>) : [];
  return list.map((c) => ({ ...c, purpose: purposeOf(c) }));
}
