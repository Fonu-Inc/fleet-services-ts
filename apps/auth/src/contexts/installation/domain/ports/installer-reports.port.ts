export const INSTALLER_REPORT_REASONS = [
  'no_show',
  'late',
  'poor_workmanship',
  'misconduct',
  'damaged_vehicle',
  'other',
] as const;
export type InstallerReportReason = (typeof INSTALLER_REPORT_REASONS)[number];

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
};

export type InstallerReportFilter = { installerId?: string; partnerId?: string; page: number; limit: number };

export interface InstallerReports {
  add(report: StoredInstallerReport): Promise<void>;
  list(filter: InstallerReportFilter): Promise<{ items: InstallerReportView[]; total: number }>;
}

export const INSTALLER_REPORTS = Symbol('INSTALLER_REPORTS');
