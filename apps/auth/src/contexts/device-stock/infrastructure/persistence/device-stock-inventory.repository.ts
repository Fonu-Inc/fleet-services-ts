import { Inject, Injectable } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { tableExists } from '@shared/db';
import { freePlatformStockSql } from './free-platform-stock.sql';
import { DeviceStockWaitlistRepository } from './device-stock-waitlist.repository';

/** Platform inventory counts per model. */
@Injectable()
export class DeviceStockInventoryRepository {
  constructor(@Inject(DeviceStockWaitlistRepository) private readonly waitlist: DeviceStockWaitlistRepository) {}

  async modelsInInventory() {
    const em = await this.waitlist.em();
    if (!(await tableExists(em.getConnection(), 'fleet_devices'))) return [];
    return em.execute<{ manufacturer: string; model: string; total: number; available: number }[]>(`
      select min(trim(d.manufacturer)) as manufacturer, min(trim(d.model)) as model,
        count(*)::int as total, count(*) filter (where ${freePlatformStockSql('d')})::int as available
      from fleet_devices d
      where d.tenant_id = ? and d.lifecycle_status <> 'decommissioned'
        and nullif(trim(d.manufacturer), '') is not null and nullif(trim(d.model), '') is not null
      group by lower(trim(d.manufacturer)), lower(trim(d.model))
      order by lower(trim(d.manufacturer)), lower(trim(d.model))`,
      [SYSTEM_TENANT_ID, SYSTEM_TENANT_ID]);
  }
  async stock() {
    const tx = await this.waitlist.em();
    if (!(await tableExists(tx.getConnection(), 'fleet_devices'))) {
      return tx.execute<{ id: string; manufacturer: string; model: string; available: number; held: number; paid: number }[]>(
        "select id,manufacturer,model,0 available,0 held,0 paid from system_device_models where status='supported' order by manufacturer,model",
      );
    }
    return tx.execute<{ id: string; manufacturer: string; model: string; available: number; held: number; paid: number }[]>(`
      select m.id,m.manufacturer,m.model,
      count(d.id) filter(where d.hold_cause is null)::int available,
      count(d.id) filter(where d.hold_cause='stock_offer' and u.state='held')::int held,
      count(d.id) filter(where d.hold_cause='stock_offer' and u.state='paid')::int paid
      from system_device_models m left join fleet_devices d on lower(trim(d.manufacturer))=lower(trim(m.manufacturer))
        and lower(trim(d.model))=lower(trim(m.model)) and d.tenant_id=? and d.vehicle_id is null
        and d.lifecycle_status not in ('faulty','suspended','decommissioned')
      left join device_stock_offer_units u on u.device_id=d.id and u.state in ('held','paid')
      where m.status='supported' group by m.id,m.manufacturer,m.model order by m.manufacturer,m.model`,
      [SYSTEM_TENANT_ID]);
  }
}
