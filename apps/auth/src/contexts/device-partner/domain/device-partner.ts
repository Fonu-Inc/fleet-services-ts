export const DEVICE_PARTNER_STATUSES = ['invited', 'active', 'suspended'] as const;
export type DevicePartnerStatus = (typeof DEVICE_PARTNER_STATUSES)[number];

export type DevicePartnerProfile = {
  supportEmail?: string | null;
  supportPhone?: string | null;
  address?: string | null;
  logoKey?: string | null;
};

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

export const PARTNER_MODEL_STATUSES = ['waiting', 'approved', 'rejected'] as const;
export type PartnerModelStatus = (typeof PARTNER_MODEL_STATUSES)[number];

export const PARTNER_MODEL_FEATURES = [
  'obd', 'fuel_monitoring', 'sos', 'immobiliser', 'can_bus', 'temperature_sensor', 'bluetooth',
] as const;
export type PartnerModelFeature = (typeof PARTNER_MODEL_FEATURES)[number];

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
  commands: { name: string; command: string; description?: string }[];
  setupSequence: string[];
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
  simNumber: string;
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
