export type StockUnit = { imei: string; manufacturer: string; model: string };
export type StockImportOutcome = { created: number; skippedExisting: number; rejectedTotal: number };

/** Fleet owns device rows; device-stock asks it to change them. Every method throws when fleet refuses or cannot be reached. */
export interface FleetStockPort {
  importUnits(units: StockUnit[]): Promise<StockImportOutcome>;
}

export const FLEET_STOCK_PORT = Symbol('FLEET_STOCK_PORT');
