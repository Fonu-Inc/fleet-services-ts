import { Injectable } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import type { StockTx } from './device-stock-waitlist.repository';
import { freePlatformStockSql } from './free-platform-stock.sql';

export type CatalogModel = { id: string; manufacturer: string; model: string; status: string };

/** Inventory reads behind a manufacturer CSV import; every method runs in the caller's transaction. */
@Injectable()
export class ManufacturerStockImportRepository {
  /** Free platform units per lower-cased, trimmed manufacturer and model. */
  freeStockCounts(tx: StockTx, keys: { manufacturer: string; model: string }[]) {
    return tx.execute<{ manufacturer: string; model: string; available: number }[]>(`select lower(trim(d.manufacturer)) manufacturer,lower(trim(d.model)) model,
      count(*)::int available from fleet_devices d
      join jsonb_to_recordset(?::jsonb) k(manufacturer text,model text) on k.manufacturer=lower(trim(d.manufacturer)) and k.model=lower(trim(d.model))
      where ${freePlatformStockSql('d')} group by 1,2`, [JSON.stringify(keys), SYSTEM_TENANT_ID]);
  }

  catalog(tx: StockTx) {
    return tx.execute<CatalogModel[]>('select id, manufacturer, model, status from system_device_models order by id');
  }

  async registeredImeis(tx: StockTx, imeis: string[]) {
    return (await tx.execute<{ imei: string }[]>(`select distinct imei from fleet_devices
      where imei in (select jsonb_array_elements_text(?::jsonb))`, [JSON.stringify(imeis)])).map(d => d.imei);
  }

  async heldOnOffers(tx: StockTx, imeis: string[]) {
    return (await tx.execute<{ imei: string }[]>(`select imei from fleet_devices where tenant_id=? and hold_cause='stock_offer'
        and imei in (select jsonb_array_elements_text(?::jsonb))`, [SYSTEM_TENANT_ID, JSON.stringify(imeis)])).map(d => d.imei);
  }
}
