export type DeviceCommandSend = {
  id: string;
  orderId: string;
  assignmentId: string;
  /** As sent, with the SMS password masked. */
  command: string;
  status: 'sent' | 'failed';
  messageId: string | null;
  providerMessageId: string | null;
  error: string | null;
  sentBy: string;
  sentAt: Date;
};

/** The SIM numbers units are reached on and the commands sent to them from installer jobs. */
export interface DeviceCommandLog {
  /** The SIM number a unit's device answers on: the one saved on the unit, else the SIM or partner stock record for its IMEI. */
  simNumber(assignmentId: string, imei: string | null): Promise<string | null>;
  saveSimNumber(assignmentId: string, simNumber: string): Promise<void>;
  sendsSince(assignmentId: string, since: Date): Promise<DeviceCommandSend[]>;
  record(send: DeviceCommandSend): Promise<void>;
  forOrder(orderId: string): Promise<DeviceCommandSend[]>;
}

export const DEVICE_COMMAND_LOG = Symbol('DEVICE_COMMAND_LOG');
