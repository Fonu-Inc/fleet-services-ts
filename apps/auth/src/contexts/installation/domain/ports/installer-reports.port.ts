export const INSTALLER_REPORT_REASONS = [
  'no_show',
  'late',
  'poor_workmanship',
  'misconduct',
  'damaged_vehicle',
  'other',
] as const;
export type InstallerReportReason = (typeof INSTALLER_REPORT_REASONS)[number];

/** Stars taken off the average rating per report, acknowledged or not. */
export const REPORT_RATING_PENALTY = 0.5;

/** Never below 1; an unrated installer stays unrated. */
export function ratingAfterReports(rating: number | null, reports: number): number | null {
  if (rating == null) return null;
  return Math.max(1, Math.round((rating - reports * REPORT_RATING_PENALTY) * 10) / 10);
}

/** An admin's report about an installer, sent to the installer's device partner. */
export type StoredInstallerReport = {
  id: string;
  installerId: string;
  partnerId: string;
  reason: InstallerReportReason;
  details: string | null;
  reportedBy: { id: string; email: string; role: string };
  createdAt: Date;
};

export type InstallerReportView = StoredInstallerReport & {
  installerName: string;
  installerCode: string;
  partnerName: string;
  /** When the device partner acknowledged it; null until then. */
  acknowledgedAt: Date | null;
  acknowledgedBy: string | null;
};

export type InstallerReportFilter = { id?: string; installerId?: string; partnerId?: string; page: number; limit: number };

export interface InstallerReports {
  add(report: StoredInstallerReport): Promise<void>;
  list(filter: InstallerReportFilter): Promise<{ items: InstallerReportView[]; total: number }>;
  /** Only a report about one of the partner's own installers; false when there is none. Acknowledging twice keeps the first. */
  acknowledge(id: string, partnerId: string, by: string, at: Date): Promise<boolean>;
}

export const INSTALLER_REPORTS = Symbol('INSTALLER_REPORTS');
