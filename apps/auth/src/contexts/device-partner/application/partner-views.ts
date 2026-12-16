import type { PlatformValue } from '@auth/installation/domain/platform-values';
import { missingRequiredPurposes } from '@shared/devices';
import type { StoredDevicePartner, StoredPartnerModel } from '../domain/device-partner';
import type { KycStatus } from '../domain/kyc';

export function toPartnerView(p: StoredDevicePartner, kycStatus: KycStatus) {
  return {
    id: p.id,
    companyName: p.companyName,
    contactName: p.contactName,
    email: p.email,
    phoneNumber: p.phoneNumber,
    status: p.status,
    kycStatus,
    createdAt: p.createdAt.toISOString(),
  };
}

export function toModelView(m: StoredPartnerModel, available?: number, platform: PlatformValue[] = []) {
  return {
    id: m.id,
    brand: m.brand,
    manufacturer: m.manufacturer,
    model: m.model,
    deviceType: m.deviceType,
    features: m.features,
    photos: m.photoKeys.length,
    wiringNotes: m.wiringNotes,
    commands: m.commands,
    // Approved models from before purposes keep working; admin sees what a revision must add.
    missingRequiredPurposes: missingRequiredPurposes(m.commands),
    // What the platform fills into {interval_moving}, {interval_parked}, {heartbeat_minutes} and {apn}.
    platformValues: platform,
    setupSequence: m.setupSequence,
    sampleImei: m.sampleImei,
    version: m.version,
    // The password itself never leaves the server, only whether there is one.
    smsPasswordSet: m.smsPasswordEnc !== null,
    pendingRevision: m.pendingRevision && {
      version: m.pendingRevision.version,
      wiringNotes: m.pendingRevision.wiringNotes,
      commands: m.pendingRevision.commands,
      missingRequiredPurposes: missingRequiredPurposes(m.pendingRevision.commands),
      setupSequence: m.pendingRevision.setupSequence,
      smsPasswordSet: m.pendingRevision.smsPasswordEnc !== null,
      submittedAt: m.pendingRevision.submittedAt,
    },
    revisionRejectionReason: m.revisionRejectionReason,
    status: m.status,
    rejectionReason: m.rejectionReason,
    available: available ?? null,
    createdAt: m.createdAt.toISOString(),
    reviewedAt: m.reviewedAt?.toISOString() ?? null,
  };
}
