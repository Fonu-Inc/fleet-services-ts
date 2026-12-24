import { Inject, Injectable } from '@nestjs/common';
import type { InstallerCandidate, StoredInstaller } from '@auth/installation/domain/installer.repository';
import type { InstallerPool } from '@auth/installation/domain/ports/installer-pool.port';
import { DevicePartnerRepository } from './device-partner.repository';

@Injectable()
export class SqlInstallerPool implements InstallerPool {
  constructor(@Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository) {}

  async eligible(active: StoredInstaller[]): Promise<InstallerCandidate[]> {
    // shortcut: the in-memory backend has no partners, so it keeps offering to every active installer; Postgres is the real rule.
    if (!this.repo.enabled) return active;
    const partnered = active.filter((i) => i.partnerId);
    if (!partnered.length) return [];
    const ready = new Set((await this.repo.sql<{ id: string }>(`select p.id from device_partners p where p.status = 'active'
      and exists(select 1 from kyc_records k where k.subject_type = 'partner' and k.subject_id = p.id::text and k.status = 'verified')`)).map((r) => r.id));
    const schedules = await this.repo.verifiedInstallerSchedules(partnered.map((i) => i.id));
    return partnered
      .filter((i) => ready.has(i.partnerId!) && schedules.has(i.id))
      .map((i) => ({ ...i, schedule: schedules.get(i.id) }));
  }

  /** An onboarding job learns its partner here, from the units held for its application, and keeps it. */
  async partnerOfOrder(orderId: string): Promise<string | null> {
    if (!this.repo.enabled) return null;
    const [row] = await this.repo.sql<{ partner_id: string | null }>(`update installation_orders o set partner_id = coalesce(o.partner_id, (
        select p.partner_id from device_stock_waitlist r join device_stock_offers s on s.request_id = r.id
          join device_stock_offer_units u on u.offer_id = s.id join fleet_devices d on d.id = u.device_id
          join device_partner_restocks p on p.imei = d.imei and p.status = 'approved'
        where o.application_id is not null and r.application_id = o.application_id and s.state in ('held', 'paid')
        group by p.partner_id order by count(*) desc, p.partner_id limit 1))
      where o.id = ? returning o.partner_id`, [orderId]);
    return row?.partner_id ?? null;
  }
}
