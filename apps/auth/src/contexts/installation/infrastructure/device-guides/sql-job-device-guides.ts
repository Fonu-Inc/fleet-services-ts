import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { SecretCipherService } from '@shared/crypto';
import { orFallback } from '@shared/errors';
import { ObjectStorageService } from '@shared/object-storage';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type { JobDeviceGuide, JobDeviceGuides } from '@auth/installation/domain/ports/job-device-guides.port';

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
          `select m.*, c.manufacturer as catalog_manufacturer, c.model as catalog_model, c.default_port as catalog_default_port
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
    const guides = await Promise.all(wanted.map(async (pair) => {
      const k = key(pair);
      const own = partner.find((r) => key(r as Pair) === k)
        ?? partner.find((r) => r.catalog_manufacturer && key({ manufacturer: String(r.catalog_manufacturer), model: String(r.catalog_model) }) === k);
      const base = catalog.find((r) => key(r as Pair) === k);
      if (own) return this.fromPartner(pair, own, portOf(own.catalog_default_port) ?? portOf(base?.default_port));
      return base ? fromCatalog(pair, base) : null;
    }));
    return guides.filter((g): g is JobDeviceGuide => g !== null);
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
      commands: list<{ name: string; command: string; description?: string }>(row.commands)
        .map((c) => ({ name: c.name, command: c.command, description: c.description ?? null })),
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
    commands: list<string>(row.sms_commands).map((command) => ({ name: command, command, description: null })),
    setupSequence: [],
    serverPort: portOf(row.default_port),
    smsPasswordSet: false,
  };
}
