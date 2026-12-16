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
  /** What the telemetry showed when the check judged it; null on older checks. */
  telemetry?: CheckTelemetry | null;
};

export type CheckTelemetry = {
  lastReportAt: string | null;
  ignition: boolean | null;
  externalPower: boolean | null;
  signal: number | null;
  satellites: number | null;
  reports: number;
  observedIntervalSeconds: number | null;
  expectedIntervalSeconds: { moving: number; parked: number };
  carrier: 'mtn' | 'other' | 'unknown' | null;
  carrierBlocked: boolean;
};

/** server_details_alert is per job (assignment id `job:<order id>`): staff are told once. */
export type UnitNoticeKind = 'live' | 'communicating' | 'server_details_alert';

export type UnitNotice = {
  assignmentId: string;
  orderId: string;
  kind: UnitNoticeKind;
  status: 'sending' | 'sent' | 'failed';
  attempts: number;
  error: string | null;
  /** Each channel's outcome (email, sms, in_app); a retry sends only those not yet sent. */
  channels: Record<string, NoticeChannelStatus>;
  sentAt: Date | null;
  updatedAt: Date;
};

export type NoticeChannelStatus = 'sent' | 'failed';
export type NoticeOutcome = { sent: boolean; error?: string | null; channels?: Record<string, NoticeChannelStatus> };
/** The latest live facts of a unit, kept so the checklist is judged on every unit's newest reading. */
export type UnitFacts = { externalPower: boolean | null; at: Date | null };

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
  /**
   * Null when this call may not send; otherwise the channels already sent by an earlier try. It may send the first
   * time, or after a failed (or abandoned) earlier try under the attempt limit.
   */
  claimNotice?(assignmentId: string, orderId: string, kind: UnitNoticeKind, now: Date): Promise<{ sentChannels: string[] } | null>;
  settleNotice?(assignmentId: string, kind: UnitNoticeKind, outcome: NoticeOutcome, now: Date): Promise<void>;
  noticesForOrder?(orderId: string): Promise<UnitNotice[]>;
  /**
   * Completed orders since `since`, oldest completion first, with a unit linked to a vehicle whose live notice was
   * never sent and may still be retried.
   */
  ordersMissingLiveNotice?(since: Date, limit: number): Promise<string[]>;
  /** Keeps the newer of the stored and given facts. */
  saveUnitFacts?(assignmentId: string, orderId: string, facts: UnitFacts): Promise<void>;
  unitFacts?(orderId: string): Promise<Map<string, UnitFacts>>;
}

export const DEVICE_COMMAND_LOG = Symbol('DEVICE_COMMAND_LOG');
