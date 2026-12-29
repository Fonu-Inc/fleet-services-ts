export type StockUnit = { imei: string; manufacturer: string; model: string };
export type StockImportOutcome = { created: number; skippedExisting: number; rejectedTotal: number };

/** Fleet owns device rows; device-stock asks it to change them. Every method throws when fleet refuses or cannot be reached. */
export interface FleetStockPort {
  importUnits(units: StockUnit[]): Promise<StockImportOutcome>;
  /** Holds up to `quantity` free platform units of the model, from `imeis` when given; returns the held device ids, possibly fewer. */
  holdUnits(manufacturer: string, model: string, quantity: number, imeis?: string[]): Promise<string[]>;
  /** Clears stock-offer holds; ids no longer held are ignored. */
  releaseUnits(deviceIds: string[]): Promise<void>;
  /** Moves held units to the tenant; returns the ids now with that tenant, including ones moved earlier. */
  transferUnits(tenantId: string, deviceIds: string[]): Promise<string[]>;
  /** Takes unfitted units back from the tenant into platform stock; returns the ids now in stock, including ones returned earlier. */
  returnUnits(tenantId: string, deviceIds: string[]): Promise<string[]>;
}

export const FLEET_STOCK_PORT = Symbol('FLEET_STOCK_PORT');
