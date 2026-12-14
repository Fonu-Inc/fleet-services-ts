import { BadRequestException } from '@nestjs/common';

const columns = [
  'manufacturer', 'model', 'protocol_type', 'default_port', 'supports_obd', 'supports_fuel',
  'supports_sos', 'status', 'config_instructions', 'initial_stock_quantity', 'imei',
] as const;
const protocol = { tcp: 'TCP', http: 'HTTP', mqtt: 'MQTT', udp: 'UDP' } as const;
const statuses = ['supported', 'deprecated', 'blocked'] as const;
const featureColumns = [['supports_obd', 'obd2'], ['supports_fuel', 'fuel'], ['supports_sos', 'sos']] as const;
export type CsvIssue = { line: number; reason: string };
export type ManufacturerStockGroup = {
  key: string; manufacturer: string; model: string; protocolType: (typeof protocol)[keyof typeof protocol];
  defaultPort: number | null; supportedFeatures: ('obd2' | 'fuel' | 'sos')[]; status: (typeof statuses)[number];
  configurationInstructions: string | null; quantity: number; units: { imei: string; line: number }[];
};
export const manufacturerStockKey = (manufacturer: string, model: string) => JSON.stringify([manufacturer.trim().toLowerCase(), model.trim().toLowerCase()]);

/** Parse quoted commas, embedded line breaks and escaped quotes while preserving IMEIs as text. */
export function csvRecords(content: string) {
  const rows: { line: number; values: string[] }[] = [];
  let line = 1, start = 1, field = '', fields: string[] = [];
  let state: 'empty' | 'text' | 'quoted' | 'closed' = 'empty';
  const endField = () => { fields.push(field); field = ''; state = 'empty'; };
  const endRow = () => {
    endField();
    if (fields.length > 1 || fields.some(value => value.trim())) rows.push({ line: start, values: fields });
    fields = [];
  };
  content = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    if (state === 'quoted') {
      if (c === '"') {
        if (content[i + 1] === '"') { field += '"'; i++; }
        else state = 'closed';
      } else { field += c; if (c === '\n') line++; }
      continue;
    }
    if (c === ',') { endField(); continue; }
    if (c === '\n') { endRow(); start = ++line; continue; }
    if (c === '"' && state === 'empty') { state = 'quoted'; continue; }
    if (c === '"' || state === 'closed') throw new BadRequestException(`Invalid CSV quoting on line ${line}`);
    field += c;
    state = 'text';
  }
  if (state === 'quoted') throw new BadRequestException(`Unclosed CSV quote on line ${start}`);
  endRow();
  return rows;
}
export function parseManufacturerStockCsv(content: string) {
  const [header, ...rows] = csvRecords(content);
  if (!header) throw new BadRequestException('The CSV is empty');
  const headers = header.values.map(value => value.trim().toLowerCase());
  const missing = columns.filter(c => !headers.includes(c));
  if (missing.length) throw new BadRequestException(`Missing CSV columns: ${missing.join(', ')}`);
  if (new Set(headers).size !== headers.length) throw new BadRequestException('CSV column names must be unique');
  if (!rows.length) throw new BadRequestException('Add at least one device row to the CSV');
  const groups = new Map<string, ManufacturerStockGroup>();
  const seen = new Set<string>();
  const issues: CsvIssue[] = [];
  for (const { line, values } of rows) {
    if (values.length !== headers.length) { issues.push({ line, reason: 'The number of values must match the headers' }); continue; }
    const row = Object.fromEntries(columns.map(c => [c, values[headers.indexOf(c)].trim()])) as Record<typeof columns[number], string>;
    const kind = row.protocol_type.toLowerCase();
    const status = row.status.toLowerCase();
    const port = row.default_port === '' ? null : Number(row.default_port);
    const quantity = Number(row.initial_stock_quantity);
    let reason: string | null = null;
    if (!row.manufacturer || !row.model || row.manufacturer.length > 64 || row.model.length > 64) reason = 'Manufacturer and model are required and must each be at most 64 characters';
    else if (!Object.prototype.hasOwnProperty.call(protocol, kind)) reason = 'Protocol must be tcp, http, mqtt or udp';
    else if (port !== null && (!/^\d+$/.test(row.default_port) || port < 1 || port > 65535)) reason = 'Default port must be blank or a whole number from 1 to 65535';
    else if (!statuses.some(s => s === status)) reason = 'Status must be supported, deprecated or blocked';
    else if (featureColumns.some(([c]) => !['true', 'false'].includes(row[c].toLowerCase()))) reason = 'Feature flags must be true or false';
    else if (row.config_instructions.length > 5000) reason = 'Configuration instructions must be at most 5000 characters';
    else if (!/^\d+$/.test(row.initial_stock_quantity) || !Number.isSafeInteger(quantity) || quantity < 1) reason = 'Stock quantity must be a positive whole number';
    else if (!/^\d{15}$/.test(row.imei)) reason = 'IMEI must be exactly 15 digits';
    else if (seen.has(row.imei)) reason = 'IMEI appears more than once in this file';
    if (reason) { issues.push({ line, reason }); continue; }
    seen.add(row.imei);
    const key = manufacturerStockKey(row.manufacturer, row.model);
    const settings = {
      protocolType: protocol[kind as keyof typeof protocol], defaultPort: port, supportedFeatures: featureColumns.filter(([c]) => row[c].toLowerCase() === 'true').map(([, f]) => f),
      status: status as ManufacturerStockGroup['status'], configurationInstructions: row.config_instructions || null, quantity,
    };
    const group = groups.get(key);
    if (group) {
      if (Object.entries(settings).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(group[k as keyof ManufacturerStockGroup]))) {
        issues.push({ line, reason: 'All rows for this manufacturer and model must repeat the same settings and quantity' });
      }
      group.units.push({ line, imei: row.imei });
    }
    else groups.set(key, { key, manufacturer: row.manufacturer, model: row.model, ...settings, units: [{ line, imei: row.imei }] });
  }
  for (const g of groups.values()) if (g.quantity !== g.units.length) issues.push({ line: g.units[0].line, reason: `Stock quantity for ${g.manufacturer} ${g.model} must equal the number of CSV rows for that model` });
  return { groups: [...groups.values()], issues };
}
