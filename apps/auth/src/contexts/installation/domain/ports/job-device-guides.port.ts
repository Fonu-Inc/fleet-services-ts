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
  commands: { name: string; command: string; description: string | null }[];
  setupSequence: string[];
};

export interface JobDeviceGuides {
  /** One guide per model found, in the order asked; models nobody recorded are left out. */
  forModels(partnerId: string | null, models: { manufacturer: string; model: string }[]): Promise<JobDeviceGuide[]>;
}

export const JOB_DEVICE_GUIDES = Symbol('JOB_DEVICE_GUIDES');
