import { createHash, randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { errorMessage, on, rethrowAs } from '@shared/errors';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { tableExists } from '@shared/db';
import { isLuhnValid } from '@shared/devices';
import { DEVICE_MODEL_CATALOG_REPOSITORY, type DeviceModelCatalogRepository } from '@auth/device-catalog/domain/device-model-catalog.repository';
import { SystemDeviceModelConflictError } from '@auth/device-catalog/domain/system-device-model.errors';
import { FLEET_STOCK_PORT, type FleetStockPort } from '../../domain/fleet-stock.port';
import { DeviceStockWaitlistRepository } from '../../infrastructure/persistence/device-stock-waitlist.repository';
import { freePlatformStockSql } from '../../infrastructure/persistence/free-platform-stock.sql';
import { manufacturerStockKey, parseManufacturerStockCsv, type ManufacturerStockGroup } from '../support/manufacturer-stock-csv';

type Tx = Parameters<Parameters<DeviceStockWaitlistRepository['atomic']>[0]>[0];
type Catalog = { id: string; manufacturer: string; model: string; status: string };
type Group = { input: ManufacturerStockGroup; catalog: Catalog | undefined; fresh: string[] };
const chunks = <T>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

@Injectable()
export class ManufacturerStockImportService {
  private readonly logger = new Logger(ManufacturerStockImportService.name);

  constructor(
    @Inject(DeviceStockWaitlistRepository) private readonly stock: DeviceStockWaitlistRepository,
    @Inject(FLEET_STOCK_PORT) private readonly fleet: FleetStockPort,
    @Inject(DEVICE_MODEL_CATALOG_REPOSITORY) private readonly catalog: DeviceModelCatalogRepository,
  ) {}

  private async stockCounts(tx: Tx, groups: Group[]) {
    const keys = groups.map(({ input }) => { const [manufacturer, model] = JSON.parse(input.key) as [string, string]; return { manufacturer, model }; });
    const rows = await tx.execute<{ manufacturer: string; model: string; available: number }[]>(`select lower(trim(d.manufacturer)) manufacturer,lower(trim(d.model)) model,
      count(*)::int available from fleet_devices d
      join jsonb_to_recordset(?::jsonb) k(manufacturer text,model text) on k.manufacturer=lower(trim(d.manufacturer)) and k.model=lower(trim(d.model))
      where ${freePlatformStockSql('d')} group by 1,2`, [JSON.stringify(keys), SYSTEM_TENANT_ID]);
    return new Map(rows.map(r => [manufacturerStockKey(r.manufacturer, r.model), r.available]));
  }

  private async review(tx: Tx, content: string, parsed: ReturnType<typeof parseManufacturerStockCsv>) {
    if (!(await tableExists(tx.getConnection(), 'fleet_devices'))) throw new ServiceUnavailableException('Device inventory is not available');
    const catalog = await tx.execute<Catalog[]>('select id, manufacturer, model, status from system_device_models order by id');
    const byKey = new Map<string, Catalog[]>();
    for (const model of catalog) {
      const key = manufacturerStockKey(model.manufacturer, model.model);
      byKey.set(key, [...(byKey.get(key) ?? []), model]);
    }
    const imeis = parsed.groups.flatMap(g => g.units.map(u => u.imei));
    const existing = new Set((await tx.execute<{ imei: string }[]>(`select distinct imei from fleet_devices
      where imei in (select jsonb_array_elements_text(?::jsonb))`, [JSON.stringify(imeis)])).map(d => d.imei));
    const issues = [...parsed.issues];
    for (const unit of parsed.groups.flatMap(g => g.units)) if (!isLuhnValid(unit.imei)) issues.push({ line: unit.line, reason: 'IMEI fails the check-digit test' });
    const groups: Group[] = parsed.groups.map(input => {
      const matches = byKey.get(input.key) ?? [];
      const fresh = input.units.filter(u => !existing.has(u.imei)).map(u => u.imei);
      if (matches.length > 1) issues.push({ line: input.units[0].line, reason: 'More than one catalog entry matches this manufacturer and model' });
      if (!matches.length && fresh.length < 2) issues.push({ line: input.units[0].line, reason: 'A new model needs at least two valid, unregistered IMEIs' });
      return { input, catalog: matches[0], fresh };
    });
    const counts = await this.stockCounts(tx, groups);
    const fingerprint = createHash('sha256').update(content).update(JSON.stringify(groups.map(g => [g.catalog?.id ?? null, g.catalog?.status ?? null, g.fresh]))).digest('hex');
    const view = groups.map(({ input, catalog, fresh }) => {
      const current = counts.get(input.key) ?? 0;
      const sellable = (catalog?.status ?? input.status) === 'supported';
      return {
        manufacturer: catalog?.manufacturer ?? input.manufacturer, model: catalog?.model ?? input.model,
        mode: catalog ? 'restock' as const : 'new' as const, quantity: input.quantity,
        newUnits: fresh.length, skipped: input.units.length - fresh.length,
        currentAvailable: catalog && sellable ? current : 0, projectedAvailable: sellable ? current + fresh.length : 0,
      };
    });
    return { groups, fingerprint, view, issues, canUpload: !issues.length && groups.some(g => g.fresh.length > 0) };
  }

  async preview(content: string) {
    const parsed = parseManufacturerStockCsv(content);
    return this.stock.atomic(async tx => {
      const r = await this.review(tx, content, parsed);
      return { groups: r.view, fingerprint: r.fingerprint, issues: r.issues.slice(0, 200), issueCount: r.issues.length, canUpload: r.canUpload };
    });
  }

  async commit(content: string, fingerprint: string, actorId: string) {
    const parsed = parseManufacturerStockCsv(content);
    const r = await this.stock.atomic(async tx => {
      const reviewed = await this.review(tx, content, parsed);
      if (!reviewed.canUpload || reviewed.fingerprint !== fingerprint) {
        throw new ConflictException('This CSV can no longer be uploaded as reviewed. Run the preview again.');
      }
      return reviewed;
    });
    // Fleet reads the catalog over HTTP, so a new model is committed before its units are imported.
    for (const { input, catalog, fresh } of r.groups) {
      if (!fresh.length) continue;
      const createdModel = catalog ? null : await this.createModel(input, actorId);
      let added = 0;
      try {
        for (const batch of chunks(fresh, 1000)) {
          const outcome = await this.fleet.importUnits(batch.map(imei => ({ imei, manufacturer: catalog?.manufacturer ?? input.manufacturer, model: catalog?.model ?? input.model })));
          added += outcome.created;
          if (outcome.created !== batch.length) throw new ConflictException('Device registrations changed. Run the preview again.');
        }
      } catch (error) {
        if (createdModel && !added) await this.catalog.deleteById(createdModel)
          .catch(cleanup => this.logger.warn(`manufacturer_stock_model_orphaned:${createdModel}:${errorMessage(cleanup)}`));
        throw error;
      }
    }
    // Waitlisted requests get first claim on the new units. Re-running is safe: allocation only fills what each request still waits for.
    return this.stock.atomic(async tx => {
      await this.stock.allocate(tx);
      const counts = await this.stockCounts(tx, r.groups);
      const held = new Set((await tx.execute<{ imei: string }[]>(`select imei from fleet_devices where tenant_id=? and hold_cause='stock_offer'
        and imei in (select jsonb_array_elements_text(?::jsonb))`, [SYSTEM_TENANT_ID, JSON.stringify(r.groups.flatMap(g => g.fresh))])).map(d => d.imei));
      return r.view.map((view, i) => {
        const { input, catalog, fresh } = r.groups[i];
        return {
          manufacturer: view.manufacturer, model: view.model, mode: view.mode, added: fresh.length, skipped: view.skipped,
          held: fresh.filter(imei => held.has(imei)).length,
          available: (catalog?.status ?? input.status) === 'supported' ? (counts.get(input.key) ?? 0) : 0
        };
      });
    });
  }

  private async createModel(input: ManufacturerStockGroup, actorId: string) {
    const now = new Date();
    const id = randomUUID();
    await rethrowAs(
      () => this.catalog.save({
        id, manufacturer: input.manufacturer, model: input.model, deviceType: null, protocolType: input.protocolType,
        defaultPort: input.defaultPort, supportedFeatures: input.supportedFeatures, status: input.status,
        configurationInstructions: input.configurationInstructions, smsCommands: [], wiringNotes: null, diagramUrls: [],
        createdByUserId: actorId, createdAt: now, updatedAt: now
      }),
      [on(SystemDeviceModelConflictError, () => new ConflictException('A matching catalog model was just created. Run the preview again to import as a restock.'))],
    );
    return id;
  }
}
