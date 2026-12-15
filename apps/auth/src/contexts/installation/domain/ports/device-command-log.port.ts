import type { DeviceCheckStatus, GprsSettings, ExpectedSettings, SettingMismatch } from '@auth/installation/domain/device-check';

export type DeviceCommandVia = 'gprs' | 'installer_phone' | 'sms';

export type DeviceCommandStatus = 'awaiting_reply' | 'replied' | 'no_reply' | 'opened_on_phone' | 'failed' | 'sent';

export type DeviceCommandSend = {
  id: string;
  orderId: string;
  assignmentId: string;
  /** As sent, with the SMS password masked. */
  command: string;
  via: DeviceCommandVia;
  status: DeviceCommandStatus;
  reply: string | null;
  replyAt: Date | null;
  error: string | null;
  /** Null when the platform sent it during a device check. */
  sentBy: string | null;
  sentAt: Date;
};

export type DeviceCheck = {
  assignmentId: string;
  orderId: string;
  status: DeviceCheckStatus;
  reason: string | null;
  online: boolean | null;
  gpsFix: boolean | null;
  readBack: GprsSettings | null;
  expected: ExpectedSettings | null;
  mismatches: SettingMismatch[];
  corrected: boolean;
  gprssetReply: string | null;
  paramReply: string | null;
  startedAt: Date;
  finishedAt: Date | null;
};

/** The SIM numbers units are reached on, the commands sent to them, and each unit's setup check. */
export interface DeviceCommandLog {
  /** The SIM number a unit's device answers on: the one saved on the unit, else the SIM or partner stock record for its IMEI. */
  simNumber(assignmentId: string, imei: string | null): Promise<string | null>;
  saveSimNumber(assignmentId: string, simNumber: string): Promise<void>;
  sendsSince(assignmentId: string, since: Date): Promise<DeviceCommandSend[]>;
  record(send: DeviceCommandSend): Promise<void>;
  settle(id: string, status: DeviceCommandStatus, reply: string | null, replyAt: Date | null): Promise<void>;
  forOrder(orderId: string): Promise<DeviceCommandSend[]>;
  check(assignmentId: string): Promise<DeviceCheck | null>;
  checksForOrder(orderId: string): Promise<DeviceCheck[]>;
  /** False when a check for this unit is already running and started recently. */
  startCheck(assignmentId: string, orderId: string, now: Date): Promise<boolean>;
  saveCheck(check: DeviceCheck): Promise<void>;
  /** True the first time only: the customer is told a unit is live once. */
  claimLiveNotice(assignmentId: string, orderId: string): Promise<boolean>;
}

export const DEVICE_COMMAND_LOG = Symbol('DEVICE_COMMAND_LOG');
