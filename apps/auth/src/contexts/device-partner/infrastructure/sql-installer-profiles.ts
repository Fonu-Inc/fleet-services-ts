import { Inject, Injectable } from '@nestjs/common';
import type { InstallerProfile, InstallerProfiles } from '@auth/installation/domain/ports/installer-profiles.port';
import { ratingAfterReports } from '@auth/installation/domain/ports/installer-reports.port';
import { DevicePartnerRepository } from './device-partner.repository';

type Row = {
  id: string;
  partner_id: string | null;
  company_name: string | null;
  kyc_status: string | null;
  lga: string | null;
  middle_name: string | null;
  working_days: unknown;
  time_slots: unknown;
  average_rating: string | number | null;
  rating_count: string | number;
  report_count: string | number;
};

const strings = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);

@Injectable()
export class SqlInstallerProfiles implements InstallerProfiles {
  constructor(@Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository) {}

  async profiles(installerIds: string[]): Promise<Map<string, InstallerProfile>> {
    if (!this.repo.enabled || !installerIds.length) return new Map();
    const rows = await this.repo.sql<Row>(
      `select i.id, p.id::text as partner_id, p.company_name,
              k.status as kyc_status, k.fields->>'lga' as lga, k.fields->>'middleName' as middle_name,
              k.fields->'workingDays' as working_days, k.fields->'timeSlots' as time_slots,
              r.average_rating, coalesce(r.rating_count, 0) as rating_count,
              (select count(*) from installer_reports x where x.installer_id = i.id::text) as report_count
         from installers i
         left join device_partners p on p.id = i.partner_id
         left join kyc_records k on k.subject_type = 'installer' and k.subject_id = i.id::text
         left join lateral (
           select round(avg(f.rating)::numeric, 1) as average_rating, count(*) as rating_count
             from installation_feedback f join installation_orders o on o.id = f.order_id
            where o.installer_id = i.id::text
         ) r on true
        where i.id::text in (select jsonb_array_elements_text(?::jsonb))`,
      [JSON.stringify(installerIds)],
    );
    return new Map(rows.map((r) => [r.id, {
      partner: r.partner_id ? { id: r.partner_id, companyName: r.company_name ?? '' } : null,
      kycStatus: r.kyc_status ?? 'not_started',
      lga: r.lga,
      middleName: r.middle_name,
      workingDays: strings(r.working_days),
      timeSlots: strings(r.time_slots),
      averageRating: ratingAfterReports(r.average_rating == null ? null : Number(r.average_rating), Number(r.report_count)),
      ratingCount: Number(r.rating_count),
      reportCount: Number(r.report_count),
    }]));
  }
}
