import { INSTALLATION_SLOT_HOURS, type InstallationTimeSlot } from './installation-order';
import type { InstallerNotificationPreferences } from './installer';
import { INSTALLER_TICKET_STATUS_LABELS } from './installer-support';

export const INSTALLER_NOTIFICATION_TYPES = [
  'job_assigned',
  'job_updated',
  'job_reminder',
  'job_cancelled',
  'issue_resolved',
  'device_verified',
  'device_verification_failed',
  'support_ticket_updated',
  'job_closed',
  'job_overdue',
  'job_withdrawn',
  'availability_reminder',
] as const;
export type InstallerNotificationType = (typeof INSTALLER_NOTIFICATION_TYPES)[number];
export type JobNotificationType = Exclude<InstallerNotificationType, 'support_ticket_updated' | 'availability_reminder'>;

export type NotificationToggle = keyof InstallerNotificationPreferences;
type TypeToggle = Exclude<NotificationToggle, 'emailAlerts' | 'pushAlerts' | 'inPlatformAlerts'>;

export const NOTIFICATION_TOGGLES: readonly NotificationToggle[] = [
  'newInstallationOffers',
  'scheduleReminders',
  'jobAndIssueUpdates',
  'supportTicketUpdates',
  'emailAlerts',
  'pushAlerts',
  'inPlatformAlerts',
];

export const DEFAULT_NOTIFICATION_PREFERENCES: InstallerNotificationPreferences = {
  newInstallationOffers: true,
  scheduleReminders: true,
  jobAndIssueUpdates: true,
  supportTicketUpdates: true,
  emailAlerts: true,
  pushAlerts: true,
  inPlatformAlerts: true,
};

const TYPE_TOGGLES: Record<InstallerNotificationType, TypeToggle> = {
  job_assigned: 'newInstallationOffers',
  job_reminder: 'scheduleReminders',
  job_updated: 'jobAndIssueUpdates',
  job_cancelled: 'jobAndIssueUpdates',
  issue_resolved: 'jobAndIssueUpdates',
  device_verified: 'jobAndIssueUpdates',
  device_verification_failed: 'jobAndIssueUpdates',
  support_ticket_updated: 'supportTicketUpdates',
  job_closed: 'jobAndIssueUpdates',
  job_overdue: 'jobAndIssueUpdates',
  job_withdrawn: 'jobAndIssueUpdates',
  availability_reminder: 'scheduleReminders',
};

/** Known toggles only, each defaulting to on. */
export function preferencesOf(stored: Partial<InstallerNotificationPreferences> | null): InstallerNotificationPreferences {
  const entries = NOTIFICATION_TOGGLES.map((toggle) => [toggle, stored?.[toggle] ?? DEFAULT_NOTIFICATION_PREFERENCES[toggle]]);
  return Object.fromEntries(entries) as InstallerNotificationPreferences;
}

export function typeToggle(type: InstallerNotificationType): TypeToggle {
  return TYPE_TOGGLES[type];
}

export type NotifiedDevice = { manufacturer: string; model: string; imei: string };

export type NotificationFacts = {
  jobNumber: string;
  scheduledDate: Date;
  timeSlot: InstallationTimeSlot;
  device?: NotifiedDevice;
  reason?: string;
  customer?: string;
  rating?: number;
  address?: string;
};

export type NotificationCopy = { title: string; body: string };

const SLOT_NAMES: Record<InstallationTimeSlot, string> = { morning: 'Morning', afternoon: 'Afternoon' };

const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });

const weekdayDayMonth = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

function hour(h: number): string {
  if (h === 12) return '12pm';
  return h > 12 ? `${h - 12}pm` : `${h}am`;
}

/** "Tue 16 Dec, morning (8am–12pm)". Stored dates are the Lagos day at UTC midnight. */
export function slotWhen(scheduledDate: Date, timeSlot: InstallationTimeSlot): string {
  const { start, end } = INSTALLATION_SLOT_HOURS[timeSlot];
  return `${weekdayDayMonth.format(scheduledDate).replace(',', '')}, ${timeSlot} (${hour(start)}–${hour(end)})`;
}

/** The SMS an installer gets for a new job. */
export function jobAssignedSms(f: NotificationFacts): string {
  const head = `FleetPro: New job ${f.jobNumber}, ${slotWhen(f.scheduledDate, f.timeSlot)}`;
  const tail = '. Open the installer app for details.';
  const room = 160 - head.length - tail.length - 2;
  const address = f.address && room > 10 ? `, ${f.address.length > room ? `${f.address.slice(0, room - 1).trimEnd()}…` : f.address}` : '';
  return `${head}${address}${tail}`;
}

function deviceName(device: NotifiedDevice | undefined): string {
  if (!device) return 'A device';
  const name = `${device.manufacturer} ${device.model}`.trim() || 'Device';
  return device.imei ? `${name} (${device.imei})` : name;
}

function sentence(text: string | undefined): string {
  return (text ?? 'unknown reason').trim().replace(/\.+$/, '');
}

const COPY: Record<JobNotificationType, (facts: NotificationFacts) => NotificationCopy> = {
  job_assigned: (f) => ({
    title: `New job ${f.jobNumber}`,
    body: `${slotWhen(f.scheduledDate, f.timeSlot)}${f.address ? `, ${f.address}` : ''}. Open the installer app for details.`,
  }),
  job_updated: (f) => ({ title: 'Job updated', body: `Installation details for Job #${f.jobNumber} have been updated.` }),
  job_reminder: (f) => ({
    title: 'Installation reminder',
    body: `Your installation for Job #${f.jobNumber} is tomorrow, ${dayMonth.format(f.scheduledDate)} (${SLOT_NAMES[f.timeSlot]}).`,
  }),
  job_cancelled: (f) => ({ title: 'Job cancelled', body: `Job #${f.jobNumber} has been cancelled.` }),
  issue_resolved: (f) => ({
    title: 'Issue resolved',
    body: `The issue on Job #${f.jobNumber} has been resolved. The job has resumed.`,
  }),
  device_verified: (f) => ({
    title: 'Device verified',
    body: `${deviceName(f.device)} on Job #${f.jobNumber} is now reporting.`,
  }),
  device_verification_failed: (f) => ({
    title: 'Device verification failed',
    body: `${deviceName(f.device)} on Job #${f.jobNumber} failed verification: ${sentence(f.reason)}.`,
  }),
  job_closed: (f) => ({
    title: `Job #${f.jobNumber} closed`,
    body: `${f.customer || 'The customer'} rated the installation ${f.rating}/5.`,
  }),
  job_overdue: (f) => ({
    title: `Job #${f.jobNumber} is overdue`,
    body: `Job #${f.jobNumber} was due on ${dayMonth.format(f.scheduledDate)} and has not been completed. Contact support to reschedule.`,
  }),
  job_withdrawn: (f) => ({
    title: `Job ${f.jobNumber} reassigned`,
    body: `Job #${f.jobNumber} has been given to another installer. You no longer need to attend.`,
  }),
};

export const AVAILABILITY_REMINDER_COPY: NotificationCopy = {
  title: "You're still online",
  body: 'Your working day has ended. Go offline if you do not want new job offers.',
};

export function notificationCopy(type: JobNotificationType, facts: NotificationFacts): NotificationCopy {
  return COPY[type](facts);
}

/** What an admin did to an installer's ticket: moved it to a status at an instant, or replied with a message. */
export type TicketChange = { status: string; at: Date } | { messageId: string };

/** One key per change: a ticket back in a status it had before is a new change. */
export function ticketChangeKey(ticketId: string, change: TicketChange): string {
  if ('messageId' in change) return `${ticketId}:message:${change.messageId}`;
  return `${ticketId}:status:${change.status}:${change.at.toISOString()}`;
}

export function ticketUpdateCopy(displayId: string, change: TicketChange): NotificationCopy {
  if ('messageId' in change) {
    return { title: 'New support reply', body: `Support replied to your ticket ${displayId}.` };
  }
  const status = INSTALLER_TICKET_STATUS_LABELS[change.status] ?? change.status;
  return { title: 'Support ticket updated', body: `Your support ticket ${displayId} is now ${status}.` };
}

export class InstallerNotificationNotFoundError extends Error {
  constructor() {
    super('Notification not found');
    this.name = 'InstallerNotificationNotFoundError';
  }
}
