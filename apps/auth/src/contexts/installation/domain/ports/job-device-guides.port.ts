import type { CommandPurpose } from '@shared/devices';
import type { SetupValues } from '@auth/installation/domain/device-command';

/** How to fit and set up one device model, as its device partner (or else the platform catalogue) recorded it. */
export type JobDeviceGuide = {
  manufacturer: string;
  model: string;
  source: 'partner' | 'catalog';
  brand: string | null;
  deviceType: string | null;
  features: string[];
  photoUrls: string[];
  wiringNotes: string | null;
  installGuide: string | null;
  commands: { name: string; command: string; purpose: CommandPurpose; description: string | null }[];
  setupSequence: string[];
  /** The port devices of this model report to; null when the catalogue has none. */
  serverPort: number | null;
  smsPasswordSet: boolean;
  /** Intervals, heartbeat and APN the platform fills in; absent where no config was read. */
  setupValues?: SetupValues;
};

export interface JobDeviceGuides {
  /** One guide per model found, in the order asked; models nobody recorded are left out. */
  forModels(partnerId: string | null, models: { manufacturer: string; model: string }[]): Promise<JobDeviceGuide[]>;
  /** The partner's SMS password for this model, decrypted; null when none is saved. */
  smsPassword?(partnerId: string | null, model: { manufacturer: string; model: string }): Promise<string | null>;
}

export const JOB_DEVICE_GUIDES = Symbol('JOB_DEVICE_GUIDES');
