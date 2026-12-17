import { Inject, Injectable } from '@nestjs/common';
import type {
  InstallerReportFilter,
  InstallerReportReason,
  InstallerReports,
  InstallerReportView,
  StoredInstallerReport,
} from '@auth/installation/domain/ports/installer-reports.port';
import { DevicePartnerRepository } from './device-partner.repository';

type Row = {
  id: string;
  installer_id: string;
  partner_id: string;
  reason: InstallerReportReason;
  details: string | null;
  reported_by: string;
  reporter_email: string;
  reporter_role: string;
  created_at: Date | string;
  acknowledged_at: Date | string | null;
  acknowledged_by: string | null;
  installer_name: string | null;
  installer_code: string | null;
  partner_name: string | null;
  total: string | number;
};

@Injectable()
export class SqlInstallerReports implements InstallerReports {
  constructor(@Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository) {}

  async add(report: StoredInstallerReport): Promise<void> {
    await this.repo.sql(
      `insert into installer_reports (id, installer_id, partner_id, reason, details, reported_by, reporter_email, reporter_role, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [report.id, report.installerId, report.partnerId, report.reason, report.details,
        report.reportedBy.id, report.reportedBy.email, report.reportedBy.role, report.createdAt],
    );
  }

  async list(filter: InstallerReportFilter): Promise<{ items: InstallerReportView[]; total: number }> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.id) {
      where.push('r.id = ?');
      params.push(filter.id);
    }
    if (filter.installerId) {
      where.push('r.installer_id = ?');
      params.push(filter.installerId);
    }
    if (filter.partnerId) {
      where.push('r.partner_id = ?::uuid');
      params.push(filter.partnerId);
    }
    const rows = await this.repo.sql<Row>(
      `select r.*, trim(coalesce(i.first_name, '') || ' ' || coalesce(i.last_name, '')) as installer_name,
              i.code as installer_code, p.company_name as partner_name, count(*) over () as total
         from installer_reports r
         left join installers i on i.id::text = r.installer_id
         left join device_partners p on p.id = r.partner_id
        ${where.length ? `where ${where.join(' and ')}` : ''}
        order by r.created_at desc
        limit ? offset ?`,
      [...params, filter.limit, (filter.page - 1) * filter.limit],
    );
    return {
      total: rows.length ? Number(rows[0].total) : 0,
      items: rows.map((r) => ({
        id: r.id,
        installerId: r.installer_id,
        partnerId: r.partner_id,
        reason: r.reason,
        details: r.details,
        reportedBy: { id: r.reported_by, email: r.reporter_email, role: r.reporter_role },
        createdAt: new Date(r.created_at),
        installerName: r.installer_name ?? '',
        installerCode: r.installer_code ?? '',
        partnerName: r.partner_name ?? '',
        acknowledgedAt: r.acknowledged_at ? new Date(r.acknowledged_at) : null,
        acknowledgedBy: r.acknowledged_by,
      })),
    };
  }

  async acknowledge(id: string, partnerId: string, by: string, at: Date): Promise<boolean> {
    const rows = await this.repo.sql<{ id: string }>(
      `update installer_reports r
          set acknowledged_at = coalesce(r.acknowledged_at, ?), acknowledged_by = coalesce(r.acknowledged_by, ?)
        where r.id = ? and r.partner_id = ?::uuid
          and exists (select 1 from installers i where i.id::text = r.installer_id and i.partner_id = r.partner_id)
        returning r.id`,
      [at, by, id, partnerId],
    );
    return rows.length > 0;
  }
}
