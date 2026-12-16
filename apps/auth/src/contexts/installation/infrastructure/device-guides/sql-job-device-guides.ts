import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { SecretCipherService } from '@shared/crypto';
import { orFallback } from '@shared/errors';
import { ObjectStorageService } from '@shared/object-storage';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { inferPurpose, isLocationCommand, purposeOf } from '@shared/devices';
import type { JobDeviceGuide, JobDeviceGuides } from '@auth/installation/domain/ports/job-device-guides.port';
import type { SetupValues } from '@auth/installation/domain/device-command';
import { overridesOf } from '@auth/installation/infrastructure/device-guides/sql-model-setup-values.store';
import { resolveSetupValues } from '@auth/installation/domain/platform-values';

const PHOTO_URL_TTL_SECONDS = 3600;
/** The partner portal stores the install guide after this mark inside wiring notes. */
const GUIDE_MARK = '\n\n--- Installation guide ---\n';

type Row = Record<string, unknown>;
type Pair = { manufacturer: string; model: string };

const key = (p: Pair) => `${p.manufacturer.trim()}|${p.model.trim()}`.toLowerCase();
const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

export function splitGuide(notes: string | null): { wiringNotes: string | null; installGuide: string | null } {
  const [wiring = '', guide = ''] = (notes ?? '').split(GUIDE_MARK);
  return { wiringNotes: wiring.trim() || null, installGuide: guide.trim() || null };
}

@Injectable()
export class SqlJobDeviceGuides implements JobDeviceGuides {
  private readonly logger = new Logger(SqlJobDeviceGuides.name);

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(ObjectStorageService) private readonly storage: ObjectStorageService,
    @Inject(SecretCipherService) private readonly cipher: SecretCipherService,
  ) {}

  async forModels(partnerId: string | null, models: Pair[]): Promise<JobDeviceGuide[]> {
    const wanted = [...new Map(models.filter((m) => m.manufacturer && m.model).map((m) => [key(m), m])).values()];
    if (!wanted.length || this.config.persistence.backend !== 'mikro-orm') return [];
    const conn = (await getAuthOrm(this.config.db)).em.getConnection();
    const keys = wanted.map(key);
    const partner = partnerId
      ? await conn.execute<Row[]>(
          `select m.*, c.manufacturer as catalog_manufacturer, c.model as catalog_model, c.default_port as catalog_default_port,
                  c.interval_moving_seconds as catalog_interval_moving, c.interval_parked_seconds as catalog_interval_parked,
                  c.heartbeat_minutes as catalog_heartbeat_minutes, c.apn as catalog_apn
             from device_partner_models m left join system_device_models c on c.id::text = m.catalog_id::text
            where m.partner_id = ? and m.status = 'approved'
              and (lower(btrim(m.manufacturer)) || '|' || lower(btrim(m.model)) in (${keys.map(() => '?').join(',')})
                or lower(btrim(c.manufacturer)) || '|' || lower(btrim(c.model)) in (${keys.map(() => '?').join(',')}))`,
          [partnerId, ...keys, ...keys],
        )
      : [];
    const catalog = await conn.execute<Row[]>(
      `select * from system_device_models
        where lower(btrim(manufacturer)) || '|' || lower(btrim(model)) in (${keys.map(() => '?').join(',')})`,
      keys,
    );
    const guides = await Promise.all(wanted.map(async (pair): Promise<JobDeviceGuide | null> => {
      const k = key(pair);
      const own = partner.find((r) => key(r as Pair) === k)
        ?? partner.find((r) => r.catalog_manufacturer && key({ manufacturer: String(r.catalog_manufacturer), model: String(r.catalog_model) }) === k);
      const base = catalog.find((r) => key(r as Pair) === k);
      if (own) {
        const overrides = own.catalog_manufacturer ? {
          interval_moving_seconds: own.catalog_interval_moving, interval_parked_seconds: own.catalog_interval_parked,
          heartbeat_minutes: own.catalog_heartbeat_minutes, apn: own.catalog_apn,
        } : base;
        const guide = await this.fromPartner(pair, own, portOf(own.catalog_default_port) ?? portOf(base?.default_port));
        return { ...guide, setupValues: this.setupValues(overrides) };
      }
      return base ? { ...fromCatalog(pair, base), setupValues: this.setupValues(base) } : null;
    }));
    return guides.filter((g): g is JobDeviceGuide => g !== null);
  }

  /** Config defaults, overridden by whatever the catalogue model sets. */
  setupValues(row: Row | null | undefined): SetupValues {
    const d = this.config.trackerSetup;
    return resolveSetupValues(d.ranges, d.apn, overridesOf(row));
  }

  async smsPassword(partnerId: string | null, pair: Pair): Promise<string | null> {
    if (!partnerId || this.config.persistence.backend !== 'mikro-orm') return null;
    const conn = (await getAuthOrm(this.config.db)).em.getConnection();
    const rows = await conn.execute<Row[]>(
      `select m.sms_password_enc from device_partner_models m left join system_device_models c on c.id::text = m.catalog_id::text
        where m.partner_id = ? and m.status = 'approved' and m.sms_password_enc is not null
          and (lower(btrim(m.manufacturer)) || '|' || lower(btrim(m.model)) = ? or lower(btrim(c.manufacturer)) || '|' || lower(btrim(c.model)) = ?)
        limit 1`,
      [partnerId, key(pair), key(pair)],
    );
    const enc = rows[0]?.sms_password_enc as string | undefined;
    return enc ? this.cipher.decrypt(enc) : null;
  }

  private async fromPartner(pair: Pair, row: Row, serverPort: number | null): Promise<JobDeviceGuide> {
    const photoUrls = await Promise.all(list<string>(row.photo_keys).map((k) =>
      orFallback(() => this.storage.createPresignedDownloadUrl({ key: k, expiresIn: PHOTO_URL_TTL_SECONDS }), null, () =>
        this.logger.warn(`device_guide_photo_unsigned:${k}`))));
    return {
      ...pair,
      source: 'partner',
      brand: (row.brand as string | null) ?? null,
      deviceType: (row.device_type as string | null) ?? null,
      features: list<string>(row.features),
      photoUrls: photoUrls.filter((u): u is string => !!u),
      ...splitGuide((row.wiring_notes as string | null) ?? null),
      commands: list<{ name: string; command: string; purpose?: unknown; description?: string }>(row.commands)
        .filter((c) => c.purpose !== 'location' && !isLocationCommand(c.command))
        .map((c) => ({ name: c.name, command: c.command, purpose: purposeOf(c), description: c.description ?? null })),
      setupSequence: list<string>(row.setup_sequence),
      serverPort,
      smsPasswordSet: !!row.sms_password_enc,
    };
  }
}

function portOf(value: unknown): number | null {
  const port = Number(value);
  return value !== null && value !== undefined && Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

function fromCatalog(pair: Pair, row: Row): JobDeviceGuide {
  return {
    ...pair,
    source: 'catalog',
    brand: null,
    deviceType: (row.device_type as string | null) ?? null,
    features: list<string>(row.supported_features),
    photoUrls: list<string>(row.diagram_urls),
    wiringNotes: (row.wiring_notes as string | null) ?? null,
    installGuide: (row.configuration_instructions as string | null) ?? null,
    commands: list<string>(row.sms_commands).filter((c) => !isLocationCommand(c)).map((command) => ({ name: command, command, purpose: inferPurpose(command), description: null })),
    setupSequence: [],
    serverPort: portOf(row.default_port),
    smsPasswordSet: false,
  };
}
