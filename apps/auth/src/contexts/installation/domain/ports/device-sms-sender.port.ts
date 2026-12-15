export type DeviceSmsResult = { messageId: string | null; providerMessageId: string | null; status: string | null };

/** Sends one SMS to a device's SIM as the platform, so the customer's wallet is not charged for setup. */
export interface DeviceSmsSender {
  send(simNumber: string, text: string): Promise<DeviceSmsResult>;
}

export const DEVICE_SMS_SENDER = Symbol('DEVICE_SMS_SENDER');
