import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AdminJobChangesUseCases } from '@auth/installation/application/use-cases/admin-job-changes.use-cases';
import type { PermissionKey } from '@shared/access';
import { AppConfigService } from '@shared/config';
import { SecretCipherService } from '@shared/crypto';
import { COMMAND_PURPOSES, LOCATION_COMMAND_MESSAGE, inferPurpose, isCommandPurpose, isLocationCommand, isLuhnValid, type CommandPurpose } from '@shared/devices';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { ObjectStorageService } from '@shared/object-storage';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { OnboardingValidationError, validateBusinessEmail, validateNigerianPhone } from '@auth/onboarding/domain/onboarding-application.validation';
import type { UploadedDocumentFile } from '@auth/onboarding/domain/onboarding-document-file';
import { canonicalLga, requireAddressLine, requireCity, requireState } from '@shared/nigeria';
import { TICKET_FILE_SCANNER, scanRefusal, type TicketFileScanner } from '@auth/support/domain/ports/ticket-file-scanner.port';
import { inspectImage } from '@auth/installation/domain/installation-image';
import { ACTIVE_JOB_STATUSES } from '@auth/installation/domain/installation-order';
import {
  ManageInstallersUseCases, type CreateInstallerInput, type ListInstallersQuery,
} from '@auth/installation/application/use-cases/manage-installers.use-cases';
import {
  ManageInstallationOrdersUseCases, type ListInstallationOrdersQuery,
} from '@auth/installation/application/use-cases/manage-installation-orders.use-cases';
import type { Staff } from '@auth/installation/application/use-cases/support/platform-staff';
import { csvRecords, manufacturerStockKey } from '@auth/device-stock/application/support/manufacturer-stock-csv';
import { DeviceStockWaitlistService } from '@auth/device-stock/application/services/device-stock-waitlist.service';
import { SIM_REPOSITORY, type SimRepository } from '@auth/sims/domain/sim.repository';
import { AccessResolver } from '../../../access-resolver';
import { FleetFactsService } from '../../../fleet-facts.service';
import { ActivityLogService } from '../../../activity-log.service';
import {
  DevicePartnerNotFoundError, DevicePartnerStateError, PARTNER_MODEL_FEATURES, passwordProblem, typedIpProblem,
  type DevicePartnerProfile, type StoredDevicePartner, type PartnerModelFeature, type PartnerModelStatus, type StoredPartnerModel, type StoredRestock,
} from '../domain/device-partner';
import { DevicePartnerRepository, type PartnerDeviceStatus, type PartnerUnitState } from '../infrastructure/device-partner.repository';
import { AdminDevicePartnersUseCases } from './admin-device-partners.use-cases';
import { installerScheduleChange, partnerInstallerFields } from '../domain/kyc';
import { KycService } from './kyc.service';
import { requirePartner, type PartnerCaller } from './partner-caller';
import { toModelView, toPartnerView } from './partner-views';
import { ModelSetupValuesService } from '@auth/installation/application/services/model-setup-values.service';

const MAX_RESTOCK_ROWS = 5000;
const MAX_MODEL_PHOTOS = 6;
const restockFingerprint = (content: string, accepted: { imei: string; model?: { id: string; status: string } }[]) =>
  createHash('sha256').update(content).update(JSON.stringify(accepted.map((r) => [r.model?.id ?? null, r.model?.status ?? null, r.imei]))).digest('hex');
const looseName = (manufacturer: string, model: string) => `${manufacturer} ${model}`.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Edit distance, stopping early once it passes the limit. */
function withinEdits(a: string, b: string, limit: number) {
  if (Math.abs(a.length - b.length) > limit) return false;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (Math.min(...row) > limit) return false;
    previous = row;
  }
  return previous[b.length] <= limit;
}

/** A saved model whose name differs from this one only by spacing, punctuation or a typo or two. */
function similarModel(pair: NewModelPair, models: StoredPartnerModel[]) {
  const name = looseName(pair.manufacturer, pair.model);
  const limit = name.length < 8 ? 1 : 2;
  return models.find((m) => withinEdits(name, looseName(m.manufacturer, m.model), limit));
}

export function parseConfirmedNewModels(value: unknown): NewModelPair[] {
  if (value == null || value === '') return [];
  let list: unknown = value;
  if (typeof value === 'string') {
    try { list = JSON.parse(value); } catch { return fail('confirmedNewModels', 'confirmedNewModels must be a JSON list of { manufacturer, model }'); }
  }
  if (!Array.isArray(list) || list.length > MAX_NEW_MODELS_PER_FILE) return fail('confirmedNewModels', `confirmedNewModels must list up to ${MAX_NEW_MODELS_PER_FILE} models`);
  return list.map((p: Record<string, unknown>) => ({ manufacturer: String(p?.manufacturer ?? '').trim(), model: String(p?.model ?? '').trim() }));
}
const URL_TTL_SECONDS = 300;
const BRANDING_KEYS = ['primaryColor', 'secondaryColor', 'accentColor'] as const;

const sameCommands = (a: StoredPartnerModel['commands'], b: StoredPartnerModel['commands']) => {
  const canon = (list: StoredPartnerModel['commands']) => JSON.stringify(list.map((c) => [c.name, c.command, c.purpose, c.description ?? null]));
  return canon(a) === canon(b);
};

/** KYC's name parts; older partners only have the full name admin entered, split first / middle / last. */
function contactNameParts(fields: Record<string, unknown>, fullName: string) {
  const own = (k: string) => (typeof fields[k] === 'string' && fields[k] ? (fields[k] as string) : null);
  if (own('contactFirstName') || own('contactLastName')) {
    return { contactFirstName: own('contactFirstName'), contactMiddleName: own('contactMiddleName'), contactLastName: own('contactLastName') };
  }
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  return {
    contactFirstName: words[0] ?? null,
    contactMiddleName: words.length > 2 ? words.slice(1, -1).join(' ') : null,
    contactLastName: words.length > 1 ? words[words.length - 1] : null,
  };
}

const fail = (field: string, message: string): never => {
  throw new OnboardingValidationError(field, message);
};
const text = (field: string, value: unknown, min: number, max: number): string => {
  const v = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (v.length < min || v.length > max) fail(field, `${field} must be between ${min} and ${max} characters`);
  return v;
};
/** Like text(), but keeps line breaks: wiring notes are multi-line and carry the install guide after a blank line. */
export const notes = (field: string, value: unknown, min: number, max: number): string => {
  const v = String(value ?? '').replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (v.length < min || v.length > max) fail(field, `${field} must be between ${min} and ${max} characters`);
  return v;
};
const optionalText = (field: string, value: unknown, max: number) => (value === null || value === '' ? null : text(field, value, 1, max));
const paging = (q: { page?: number; limit?: number }) => ({
  page: Math.max(1, Math.floor(q.page ?? 1)), limit: Math.min(100, Math.max(1, Math.floor(q.limit ?? 20))),
});

export type PartnerModelInput = {
  brand?: unknown; manufacturer?: unknown; model?: unknown; deviceType?: unknown; features?: unknown;
  wiringNotes?: unknown; commands?: unknown; setupSequence?: unknown;
  /** Optional: one unit of the model, 15 digits. */
  sampleImei?: unknown;
  /** Write-only. Leave out to keep the current one; '' or null removes it. */
  smsPassword?: unknown;
};
export type PartnerInstallerInviteInput = CreateInstallerInput & { middleName?: unknown; workingDays?: unknown; timeSlots?: unknown };
export type RestockRowInput = { modelId?: unknown; imei?: unknown };
export const RESTOCK_ISSUE_CODES = ['model_missing', 'model_unknown', 'model_similar', 'model_not_approved', 'model_details', 'too_many_new_models', 'imei_length', 'imei_check_digit', 'imei_duplicate', 'imei_registered'] as const;
export type RestockIssueCode = (typeof RESTOCK_ISSUE_CODES)[number];
export type RestockIssue = {
  line: number; imei: string; code: RestockIssueCode; reason: string;
  /** For model_similar: the saved model the row may mean. */
  suggestion?: { modelId: string; manufacturer: string; model: string };
};
export type NewModelPair = { manufacturer: string; model: string };
type NewModelDetails = Pick<StoredPartnerModel, 'deviceType' | 'wiringNotes' | 'commands'>;
/** newModel: a manufacturer and model the partner has not added, named in a CSV row, with the details its rows give or why they are wrong. */
type RestockRow = {
  line: number; named: boolean; model?: StoredPartnerModel; imei: string;
  newModel?: NewModelPair & { details?: NewModelDetails; problem?: string };
};
/** Headings the stock CSV takes, each under its accepted names. */
const RESTOCK_COLUMNS = {
  imei: ['imei', 'imei number'], manufacturer: ['manufacturer', 'brand'], model: ['model'], type: ['type', 'device type'],
  heartbeat: ['heartbeat command'], reporting: ['reporting command'], apn: ['apn command'], server: ['server command'], wiring: ['wiring notes'],
} as const;
const CSV_COMMANDS = [
  { column: 'heartbeat', name: 'Heartbeat', purpose: 'heartbeat' },
  { column: 'reporting', name: 'Reporting interval', purpose: 'reporting_interval' },
  { column: 'apn', name: 'APN', purpose: 'apn' },
  { column: 'server', name: 'Server setup', purpose: 'server_setup' },
] as const;
const MAX_NEW_MODELS_PER_FILE = 20;
const RESTOCK_REASONS: Record<RestockIssueCode, string> = {
  model_missing: 'No model named', model_unknown: 'Unknown device model', model_not_approved: 'Model not approved',
  model_similar: 'Close to a model you already have. Use that name, or confirm this is a new model',
  model_details: 'The new model details are not valid',
  too_many_new_models: `A file can add up to ${MAX_NEW_MODELS_PER_FILE} new models`,
  imei_length: 'IMEI must be exactly 15 digits', imei_check_digit: 'IMEI fails the check-digit test',
  imei_duplicate: 'IMEI appears twice in this upload', imei_registered: 'IMEI is already registered',
};
export type PartnerDevicesQuery = {
  modelId?: string; search?: string; status?: PartnerDeviceStatus; tenantId?: string; seenWithinDays?: number; page?: number; limit?: number;
};

function sampleImeiOf(value: unknown): string | null {
  if (value == null || value === '') return null;
  const imei = String(value).replace(/\s+/g, '');
  if (!/^\d{15}$/.test(imei)) return fail('sampleImei', 'IMEI must be exactly 15 digits');
  if (!isLuhnValid(imei)) return fail('sampleImei', 'IMEI fails the check-digit test');
  return imei;
}

/** The device partner's own portal: setup and KYC, installers, models, stock, the waitlist for its models, and its installations. */
@Injectable()
export class PartnerPortalUseCases {
  private readonly logger = new Logger(PartnerPortalUseCases.name);

  constructor(
    @Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository,
    @Inject(KycService) private readonly kyc: KycService,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AccessResolver) private readonly access: AccessResolver,
    @Inject(ActivityLogService) private readonly activity: ActivityLogService,
    @Inject(ManageInstallersUseCases) private readonly installers: ManageInstallersUseCases,
    @Inject(ManageInstallationOrdersUseCases) private readonly orders: ManageInstallationOrdersUseCases,
    @Inject(DeviceStockWaitlistService) private readonly waitlist: DeviceStockWaitlistService,
    @Inject(ObjectStorageService) private readonly storage: ObjectStorageService,
    @Inject(TICKET_FILE_SCANNER) private readonly scanner: TicketFileScanner,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(AdminDevicePartnersUseCases) private readonly admin: AdminDevicePartnersUseCases,
    @Inject(SecretCipherService) private readonly cipher: SecretCipherService,
    @Inject(FleetFactsService) private readonly fleet: FleetFactsService,
    @Inject(SIM_REPOSITORY) private readonly sims: SimRepository,
    @Optional() @Inject(AdminJobChangesUseCases) private readonly jobs?: AdminJobChangesUseCases,
    @Optional() @Inject(ModelSetupValuesService) private readonly setupValues?: ModelSetupValuesService,
  ) {}

  private async platformOf(models: { catalogId: string | null }[]) {
    if (!this.setupValues) return () => [];
    return this.setupValues.forCatalogIds(models.map((m) => m.catalogId));
  }


  async getStarted(token: string) {
    const { partner } = await this.caller(token, 'installer.profile.read', true);
    const kyc = this.kyc.view(await this.kyc.record('partner', partner.id));
    const [models, team, stock] = await Promise.all([
      this.repo.models({ partnerId: partner.id }), this.installers.listForPartner(partner.id, { limit: 1 }), this.repo.hasRestock(partner.id),
    ]);
    const steps = {
      kyc: kyc.status === 'verified',
      models: models.some((m) => m.status === 'approved'),
      installers: team.summary.active > 0,
      stock,
    };
    return { partner: toPartnerView(partner, kyc.status), kyc, steps, ready: Object.values(steps).every(Boolean) };
  }

  async profile(token: string) {
    const { partner } = await this.caller(token, 'installer.profile.read', true);
    return this.profileView(partner.id);
  }

  async updateProfile(token: string, input: {
    supportEmail?: unknown; supportPhone?: unknown; address?: unknown; state?: unknown; city?: unknown; lga?: unknown; branding?: unknown;
  }) {
    const { partner } = await this.caller(token, 'installer.profile.manage', true);
    const profile: DevicePartnerProfile = { ...partner.profile };
    if (input.supportEmail !== undefined) profile.supportEmail = input.supportEmail ? validateBusinessEmail(input.supportEmail) : null;
    if (input.supportPhone !== undefined) profile.supportPhone = input.supportPhone ? validateNigerianPhone(input.supportPhone, 'supportPhone') : null;
    if (input.address !== undefined) profile.address = input.address ? requireAddressLine(input.address, 'address') : null;
    if (input.state !== undefined || input.city !== undefined || input.lga !== undefined) {
      const kyc = (await this.kyc.record('partner', partner.id)).fields;
      const state = input.state !== undefined ? (input.state ? requireState(input.state) : null) : (profile.state ?? (kyc.state as string | undefined) ?? null);
      if (input.state !== undefined) profile.state = state;
      if (input.city !== undefined) profile.city = input.city ? requireCity(input.city, state, false) : null;
      if (input.lga !== undefined) {
        if (input.lga && !state) fail('lga', 'Choose a state first');
        profile.lga = input.lga ? canonicalLga(state!, input.lga) ?? fail('lga', 'Local government area must belong to the selected state') : null;
      }
    }
    const branding = input.branding === undefined ? partner.branding : this.branding(input.branding);
    await this.repo.savePartner({ ...partner, profile, branding, updatedAt: new Date() });
    return this.profileView(partner.id);
  }

  async uploadLogo(token: string, file?: UploadedDocumentFile) {
    const { partner } = await this.caller(token, 'installer.profile.manage', true);
    const image = inspectImage(file, { subject: 'Logo', maxBytes: 2 * 1024 * 1024, formats: ['jpeg', 'png', 'webp'] },
      (message) => new OnboardingValidationError('logo', message));
    await this.scan('logo', image.filename, image.mimeType, image.buffer);
    const key = `system/device-partners/${partner.id}/logo-${Date.now()}${image.extension}`;
    await this.storage.putObject({ key, body: image.buffer, contentType: image.mimeType, visibility: 'private' });
    await this.repo.savePartner({ ...partner, profile: { ...partner.profile, logoKey: key }, updatedAt: new Date() });
    const previous = partner.profile.logoKey;
    if (previous) await this.storage.deleteObject(previous, 'private').catch(() => this.logger.warn(`partner_logo_orphaned:${previous}`));
    return this.profileView(partner.id);
  }

  async kycView(token: string) {
    const { partner } = await this.caller(token, 'installer.profile.read', true);
    return this.kyc.view(await this.kyc.record('partner', partner.id));
  }

  async saveKyc(token: string, input: Record<string, unknown>) {
    const { partner } = await this.caller(token, 'installer.profile.manage', true);
    return this.kyc.view(await this.kyc.saveFields('partner', partner.id, input));
  }

  async uploadKyc(token: string, type: string, file?: UploadedDocumentFile) {
    const { partner } = await this.caller(token, 'installer.profile.manage', true);
    return this.kyc.view(await this.kyc.uploadDocument('partner', partner.id, type, file));
  }

  async openKycLiveness(token: string) {
    const { partner } = await this.caller(token, 'installer.profile.manage', true);
    return this.kyc.openLiveness('partner', partner.id);
  }

  async kycLiveness(token: string) {
    const { partner } = await this.caller(token, 'installer.profile.read', true);
    return this.kyc.livenessStatus('partner', partner.id);
  }

  async submitKyc(token: string) {
    const { partner } = await this.caller(token, 'installer.profile.manage', true);
    return this.kyc.view(await this.kyc.submit('partner', partner.id));
  }

  async kycDocument(token: string, type: string) {
    const { partner } = await this.caller(token, 'installer.profile.read', true);
    return { url: await this.kyc.documentUrl('partner', partner.id, type) };
  }

  async dashboard(token: string) {
    const { partner } = await this.caller(token, 'installer.jobs.read');
    return this.dashboardOf(partner);
  }

  async dashboardOf(partner: StoredDevicePartner) {
    const [team, { models, items, totals }, waitlist, active, outflow] = await Promise.all([
      this.installers.listForPartner(partner.id, { limit: 1 }),
      this.stockOf(partner.id),
      this.waitlistFor(partner.id),
      this.orders.listForPartner(partner.id, { statuses: [...ACTIVE_JOB_STATUSES], limit: 1 }),
      this.repo.lastStockOutflow(partner.id),
    ]);
    const free = new Map(items.map((i) => [i.model.id, i.available]));
    const iso = (d: Date | null | undefined) => (d ?? new Date(0)).toISOString();
    const time = (v: unknown) => (v ? new Date(v as string).getTime() : Number.POSITIVE_INFINITY);
    const oldestWaiting = Math.min(...waitlist.requests.filter((r) => r.waiting > 0).map((r) => time(r.joinedAt)));
    const alerts = [
      ...models.filter((m) => m.status === 'rejected').map((m) => ({
        type: 'model_rejected', modelId: m.id, message: `${m.manufacturer} ${m.model} was rejected: ${m.rejectionReason ?? ''}`.trim(),
        createdAt: iso(m.reviewedAt ?? m.updatedAt),
      })),
      ...models.filter((m) => m.status === 'approved' && !free.get(m.id)).map((m) => ({
        type: 'out_of_stock', modelId: m.id, message: `${m.manufacturer} ${m.model} has no units available`,
        createdAt: iso(outflow.get(m.id) ?? m.reviewedAt ?? m.createdAt),
      })),
      ...(waitlist.counts.unitsStillNeeded > 0 ? [{
        type: 'waitlist', modelId: null, message: `${waitlist.counts.unitsStillNeeded} units are waited for on your models`,
        createdAt: new Date(Number.isFinite(oldestWaiting) ? oldestWaiting : Date.now()).toISOString(),
      }] : []),
    ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      installers: team.summary,
      models: { approved: models.filter((m) => m.status === 'approved').length, waiting: models.filter((m) => m.status === 'waiting').length, rejected: models.filter((m) => m.status === 'rejected').length },
      stock: totals,
      activeJobs: active.total,
      waitlist: waitlist.counts,
      alerts,
    };
  }

  async listInstallers(token: string, query: ListInstallersQuery) {
    const { partner } = await this.caller(token, 'installer.team.read');
    const found = await this.installers.listForPartner(partner.id, query);
    const kyc = await this.repo.kycStatuses('installer', found.items.map((i: { id: string }) => i.id));
    return { ...found, items: found.items.map((i: { id: string }) => ({ ...i, kycStatus: kyc.get(i.id) ?? 'not_started' })) };
  }

  async listInstallerReports(token: string, query: { installerId?: string; page?: number; limit?: number }) {
    const { partner } = await this.caller(token, 'installer.team.read');
    return this.installers.listReportsForPartner(partner.id, query);
  }

  async getInstaller(token: string, id: string) {
    const { partner } = await this.caller(token, 'installer.team.read');
    const installer = await this.installers.getForPartner(partner.id, id);
    return { ...installer, kyc: this.kyc.view(await this.kyc.record('installer', id)) };
  }

  async acknowledgeInstallerReport(token: string, id: string) {
    const caller = await this.caller(token, 'installer.team.manage');
    const report = await this.installers.acknowledgeReportForPartner(this.actor(caller), caller.partner.id, id);
    if (!report) throw new DevicePartnerNotFoundError('Report not found');
    return report;
  }

  /** The schedule is checked before the invite goes out and kept as the installer's KYC answers, which their own KYC then shows. */
  async inviteInstaller(token: string, input: PartnerInstallerInviteInput) {
    const caller = await this.caller(token, 'installer.team.manage');
    const fields = partnerInstallerFields(input as Record<string, unknown>);
    const installer = await this.installers.inviteForPartner(this.actor(caller), caller.partner.id, input, fields.capabilities);
    const record = await this.repo.kyc('installer', installer.id);
    await this.repo.saveKyc({ ...record, fields: { ...record.fields, ...fields }, updatedAt: new Date() });
    return { ...installer, middleName: fields.middleName ?? null, workingDays: fields.workingDays, timeSlots: fields.timeSlots };
  }

  /** Kept with the installer's KYC answers, where the invite put them. */
  async updateInstallerSchedule(token: string, id: string, input: { workingDays?: unknown; timeSlots?: unknown }) {
    const caller = await this.caller(token, 'installer.team.manage');
    const schedule = installerScheduleChange(input);
    const installer = await this.installers.getForPartner(caller.partner.id, id);
    await this.repo.saveInstallerSchedule(id, schedule);
    await this.audit(caller, 'partner.installer.schedule_changed', `Working days and hours changed: ${installer.code}`, 'installer', id);
    return this.getInstaller(token, id);
  }

  async suspendInstaller(token: string, id: string) {
    const caller = await this.caller(token, 'installer.team.manage');
    return this.installers.suspendForPartner(this.actor(caller), caller.partner.id, id);
  }

  async reactivateInstaller(token: string, id: string) {
    const caller = await this.caller(token, 'installer.team.manage');
    return this.installers.reactivateForPartner(this.actor(caller), caller.partner.id, id);
  }

  async resendInstallerInvite(token: string, id: string) {
    const caller = await this.caller(token, 'installer.team.manage');
    return this.installers.resendInviteForPartner(this.actor(caller), caller.partner.id, id);
  }

  async listModels(token: string, status?: PartnerModelStatus) {
    const { partner } = await this.caller(token, 'installer.models.read');
    const [models, stock] = await Promise.all([this.repo.models({ partnerId: partner.id, status }), this.repo.stockByModel(partner.id)]);
    const free = new Map(stock.map((s) => [s.model_id, s.available]));
    const platform = await this.platformOf(models);
    return {
      items: models.map((m) => toModelView(m, free.get(m.id) ?? 0, platform(m.catalogId))),
      platformDefaults: this.setupValues?.values() ?? [],
    };
  }

  async getModel(token: string, id: string) {
    const { partner } = await this.caller(token, 'installer.models.read');
    const model = await this.ownModel(partner.id, id);
    const photoUrls = await Promise.all(model.photoKeys.map((key) => this.storage.createPresignedDownloadUrl({ key, expiresIn: URL_TTL_SECONDS })));
    return { ...toModelView(model, undefined, (await this.platformOf([model]))(model.catalogId)), photoUrls };
  }

  /** New models wait for Platform Admin approval; stock can only be added for approved ones. */
  async createModel(token: string, input: PartnerModelInput) {
    const caller = await this.caller(token, 'installer.models.manage');
    const details = this.modelDetails(input, null);
    if (await this.repo.modelByPair(caller.partner.id, details.manufacturer, details.model)) {
      throw new DevicePartnerStateError('You have already added this manufacturer and model');
    }
    const now = new Date();
    const smsPasswordEnc = this.smsPassword(input, null);
    this.passwordCheck(details.commands, smsPasswordEnc);
    const model: StoredPartnerModel = {
      id: randomUUID(), partnerId: caller.partner.id, catalogId: null, ...details, photoKeys: [], status: 'waiting',
      version: 1, smsPasswordEnc, pendingRevision: null, revisionRejectionReason: null,
      rejectionReason: null, reviewedBy: null, reviewedAt: null, createdAt: now, updatedAt: now,
    };
    await this.repo.saveModel(model);
    await this.audit(caller, 'installer.device_partner.model_added', `Device model added: ${model.manufacturer} ${model.model}`, 'device_partner_model', model.id);
    return toModelView(model, undefined, (await this.platformOf([model]))(model.catalogId));
  }

  /**
   * An approved model keeps its identity, and its installation details change only through a new version:
   * the edit waits as a pending revision for admin approval while the live version stays in use.
   * A waiting or rejected one can change anything and goes back for review.
   */
  async updateModel(token: string, id: string, input: PartnerModelInput) {
    const caller = await this.caller(token, 'installer.models.manage');
    const model = await this.ownModel(caller.partner.id, id);
    // Fields left out of an edit keep the pending version's values, not the live one's.
    const details = this.modelDetails(input, model.pendingRevision ? { ...model, ...model.pendingRevision } : model);
    if (model.status === 'approved' && (details.manufacturer !== model.manufacturer || details.model !== model.model
      || details.brand !== model.brand || details.deviceType !== model.deviceType || details.features.join() !== model.features.join())) {
      throw new DevicePartnerStateError('An approved model only takes changes to its wiring notes, commands, setup steps and SMS password');
    }
    if (model.status === 'approved') {
      const revised = await this.revise(model, details, input);
      return toModelView(revised, undefined, (await this.platformOf([revised]))(revised.catalogId));
    }
    const clash = await this.repo.modelByPair(caller.partner.id, details.manufacturer, details.model);
    if (clash && clash.id !== model.id) throw new DevicePartnerStateError('You have already added this manufacturer and model');
    const smsPasswordEnc = this.smsPassword(input, model.smsPasswordEnc);
    this.passwordCheck(details.commands, smsPasswordEnc);
    const next: StoredPartnerModel = {
      ...model, ...details, smsPasswordEnc, updatedAt: new Date(),
      status: 'waiting', rejectionReason: null, reviewedBy: null, reviewedAt: null,
    };
    await this.repo.saveModel(next);
    return toModelView(next, undefined, (await this.platformOf([next]))(next.catalogId));
  }

  async uploadModelPhoto(token: string, id: string, file?: UploadedDocumentFile) {
    const caller = await this.caller(token, 'installer.models.manage');
    const model = await this.ownModel(caller.partner.id, id);
    if (model.photoKeys.length >= MAX_MODEL_PHOTOS) throw new DevicePartnerStateError(`A model can have up to ${MAX_MODEL_PHOTOS} photos`);
    const image = inspectImage(file, { subject: 'Photo', maxBytes: 5 * 1024 * 1024, formats: ['jpeg', 'png', 'webp'] },
      (message) => new OnboardingValidationError('photo', message));
    await this.scan('photo', image.filename, image.mimeType, image.buffer);
    const key = `system/device-partners/${caller.partner.id}/models/${model.id}/${Date.now()}${image.extension}`;
    await this.storage.putObject({ key, body: image.buffer, contentType: image.mimeType, visibility: 'private' });
    const next = { ...model, photoKeys: [...model.photoKeys, key], updatedAt: new Date() };
    await this.repo.saveModel(next);
    return toModelView(next, undefined, (await this.platformOf([next]))(next.catalogId));
  }

  async removeModelPhoto(token: string, id: string, index: number) {
    const caller = await this.caller(token, 'installer.models.manage');
    const model = await this.ownModel(caller.partner.id, id);
    const key = model.photoKeys[index];
    if (!key) throw new DevicePartnerNotFoundError();
    const next = { ...model, photoKeys: model.photoKeys.filter((_, i) => i !== index), updatedAt: new Date() };
    await this.repo.saveModel(next);
    await this.storage.deleteObject(key, 'private').catch(() => this.logger.warn(`partner_model_photo_orphaned:${key}`));
    return toModelView(next, undefined, (await this.platformOf([next]))(next.catalogId));
  }

  async stock(token: string) {
    const { partner } = await this.caller(token, 'installer.stock.read');
    const { items, totals } = await this.stockOf(partner.id);
    return { items, totals };
  }

  private async stockOf(partnerId: string) {
    const [models, stock] = await Promise.all([this.repo.models({ partnerId }), this.repo.stockByModel(partnerId)]);
    const byModel = new Map(stock.map((s) => [s.model_id, s]));
    const items = models.map((m) => {
      const s = byModel.get(m.id);
      return {
        model: { id: m.id, manufacturer: m.manufacturer, model: m.model, status: m.status },
        pending: s?.pending ?? 0, available: s?.available ?? 0, held: s?.held ?? 0, deployed: s?.deployed ?? 0,
        unavailable: s?.unavailable ?? 0, rejected: s?.rejected ?? 0,
      };
    });
    const totals = items.reduce((a, i) => ({
      pending: a.pending + i.pending, available: a.available + i.available, held: a.held + i.held, deployed: a.deployed + i.deployed,
      unavailable: a.unavailable + i.unavailable, rejected: a.rejected + i.rejected,
    }), { pending: 0, available: 0, held: 0, deployed: 0, unavailable: 0, rejected: 0 });
    return { models, items, totals };
  }

  async units(token: string, query: { state?: PartnerUnitState; modelId?: string; deviceType?: string; search?: string; page?: number; limit?: number }) {
    const { partner } = await this.caller(token, 'installer.stock.read');
    const page = paging(query);
    return { ...(await this.repo.units(partner.id, query, page)), ...page };
  }

  /** The units with customers, including paid units whose automatic move to the customer failed. */
  async assignedDevices(token: string, query: PartnerDevicesQuery) {
    const { partner } = await this.caller(token, 'installer.devices.read');
    const page = paging(query);
    const found = await this.repo.assignedUnits(partner.id, query, page, this.config.fleet.deviceOnlineThresholdSeconds);
    const deviceIds = found.items.flatMap((i) => (i.deviceId ? [i.deviceId] : []));
    const sims = new Map((await this.sims.findByDeviceIds(deviceIds)).map((sim) => [sim.deviceId, sim]));
    const items = found.items.map(({ failedRequestId, ...item }) => {
      const sim = item.deviceId ? sims.get(item.deviceId) : undefined;
      return {
        ...item,
        waitlistRequestId: failedRequestId,
        sim: sim ? {
          iccid: sim.iccid, msisdn: sim.msisdn, carrier: sim.carrier, imsi: sim.imsi, dataUsageMb: sim.dataUsageMb,
          networkType: sim.networkType, lastActiveAt: sim.lastActivity?.toISOString() ?? null,
        } : null,
      };
    });
    return { ...found, items, ...page };
  }

  /** Corrects the firmware version or protocol of one of the partner's units with a customer. */
  async updateDevice(token: string, imei: string, input: { firmwareVersion?: unknown; protocol?: unknown }) {
    const caller = await this.caller(token, 'installer.stock.manage');
    const unit = await this.unitWithCustomer(caller.partner.id, imei);
    const patch: Record<string, string> = {};
    if (input.firmwareVersion !== undefined) patch.firmwareVersion = text('firmwareVersion', input.firmwareVersion, 1, 32);
    if (input.protocol !== undefined) {
      const protocol = String(input.protocol ?? '').trim().toLowerCase();
      if (!['tcp', 'udp'].includes(protocol)) fail('protocol', 'protocol must be tcp or udp');
      patch.protocol = protocol;
    }
    if (!Object.keys(patch).length) fail('body', 'Nothing to change');
    const result = await this.fleet.updateDevice(unit.deviceId, patch);
    if (!result.ok) throw new DevicePartnerStateError(result.message);
    await this.audit(caller, 'installer.device_partner.device_updated', `Device ${imei} details updated`, 'device', unit.deviceId);
    return { imei, ...patch };
  }

  async suspendDevice(token: string, imei: string, reason: unknown) {
    const caller = await this.caller(token, 'installer.stock.manage');
    const unit = await this.unitWithCustomer(caller.partner.id, imei);
    const why = reason == null || reason === '' ? null : text('reason', reason, 3, 500);
    const result = await this.fleet.actOnDevice(unit.deviceId, 'suspend', why);
    if (!result.ok) throw new DevicePartnerStateError(result.message);
    await this.audit(caller, 'installer.device_partner.device_suspended', `Device ${imei} suspended`, 'device', unit.deviceId);
    return { imei, status: 'suspended' as const };
  }

  async reactivateDevice(token: string, imei: string) {
    const caller = await this.caller(token, 'installer.stock.manage');
    const unit = await this.unitWithCustomer(caller.partner.id, imei);
    const result = await this.fleet.actOnDevice(unit.deviceId, 'reinstate');
    if (!result.ok) throw new DevicePartnerStateError(result.message);
    await this.audit(caller, 'installer.device_partner.device_reactivated', `Device ${imei} reactivated`, 'device', unit.deviceId);
    return { imei, status: 'reactivated' as const };
  }

  /** Takes an in-stock unit out of service. Only units still in free platform stock can be marked. */
  async markFaulty(token: string, imei: string, reason: unknown) {
    const caller = await this.caller(token, 'installer.stock.manage');
    const why = text('reason', reason, 3, 500);
    const unit = await this.repo.ownUnit(caller.partner.id, imei);
    if (!unit?.deviceId) throw new DevicePartnerNotFoundError();
    if (unit.state !== 'available') throw new DevicePartnerStateError('Only a unit in stock can be marked faulty');
    const result = await this.fleet.updateDevice(unit.deviceId, { lifecycleStatus: 'faulty' });
    if (!result.ok) throw new DevicePartnerStateError(result.message);
    await this.repo.markFaulty(caller.partner.id, imei, why);
    await this.audit(caller, 'installer.device_partner.unit_faulty', `Device ${imei} marked faulty: ${why}`, 'device', unit.deviceId);
    const [found] = (await this.repo.units(caller.partner.id, { search: imei }, { page: 1, limit: 1 })).items;
    return found;
  }

  /** Removes a model nothing refers to yet: no units uploaded and no waitlist request on it. */
  async deleteModel(token: string, id: string) {
    const caller = await this.caller(token, 'installer.models.manage');
    const model = await this.ownModel(caller.partner.id, id);
    if (await this.repo.restockCount(model.id)) throw new DevicePartnerStateError('This model has units in stock, so it cannot be deleted');
    const waited = (await this.waitlistFor(caller.partner.id)).requests
      .some((r) => manufacturerStockKey(r.manufacturer ?? '', r.model ?? '') === manufacturerStockKey(model.manufacturer, model.model) && r.waiting > 0);
    if (model.status === 'approved' && waited) throw new DevicePartnerStateError('Customers are waiting for this model, so it cannot be deleted');
    await this.repo.deleteModel(model.id);
    await Promise.all(model.photoKeys.map((key) => this.storage.deleteObject(key, 'private').catch(() => this.logger.warn(`partner_model_photo_orphaned:${key}`))));
    await this.audit(caller, 'installer.device_partner.model_deleted', `Device model deleted: ${model.manufacturer} ${model.model}`, 'device_partner_model', model.id);
    return { deleted: true };
  }

  private async unitWithCustomer(partnerId: string, imei: string) {
    const unit = await this.repo.ownUnit(partnerId, imei);
    if (!unit?.deviceId) throw new DevicePartnerNotFoundError();
    if (unit.state !== 'deployed') throw new DevicePartnerStateError('Only a device with a customer can be changed here');
    return { ...unit, deviceId: unit.deviceId };
  }

  /** Adds the good rows to stock and returns the bad ones with their line and reason. */
  async addRestock(token: string, rows: unknown) {
    const caller = await this.caller(token, 'installer.stock.manage');
    if (!Array.isArray(rows) || !rows.length || rows.length > MAX_RESTOCK_ROWS) fail('rows', `rows must list 1 to ${MAX_RESTOCK_ROWS} units`);
    const models = new Map((await this.repo.models({ partnerId: caller.partner.id })).map((m) => [m.id, m]));
    const parsed = (rows as RestockRowInput[]).map((r, i) => {
      const modelId = String(r?.modelId ?? '').trim();
      return { line: i + 1, named: !!modelId, model: models.get(modelId), imei: String(r?.imei ?? '').trim() };
    });
    return this.saveRestock(caller, await this.reviewRestock(caller.partner.id, parsed));
  }

  /** What a CSV would add, per model, and which rows would be left out; nothing is saved. */
  async previewRestockCsv(token: string, file?: UploadedDocumentFile, confirmedNew: NewModelPair[] = []) {
    const caller = await this.caller(token, 'installer.stock.manage');
    const { rows, content, models: saved } = await this.restockCsvRows(caller.partner.id, file);
    const review = await this.reviewRestock(caller.partner.id, rows, saved, confirmedNew);
    const stock = new Map((await this.repo.stockByModel(caller.partner.id)).map((s) => [s.model_id, s.available]));
    const groups = new Map<string, { model?: StoredPartnerModel; pair: NewModelPair; count: number }>();
    for (const r of review.accepted) {
      const pair = r.model ?? r.newModel!;
      const key = manufacturerStockKey(pair.manufacturer, pair.model);
      groups.set(key, { model: r.model, pair: { manufacturer: pair.manufacturer, model: pair.model }, count: (groups.get(key)?.count ?? 0) + 1 });
    }
    const models = [...groups.values()].map(({ model, pair, count }) => {
      const availableBefore = model ? stock.get(model.id) ?? 0 : 0;
      // Units of a model that waits for approval go on sale once it is approved.
      const onSale = model?.status === 'approved';
      return {
        modelId: model?.id ?? null, manufacturer: pair.manufacturer, model: pair.model,
        mode: model ? 'restock' as const : 'new' as const, modelStatus: model?.status ?? 'new' as const,
        count, availableBefore, availableAfter: availableBefore + (onSale ? count : 0),
      };
    });
    return {
      models, accepted: review.accepted.length, rejected: review.issues, rejectedCount: review.issues.length,
      fingerprint: restockFingerprint(content, review.accepted), canSave: review.accepted.length > 0,
    };
  }

  /** CSV with manufacturer, model and imei columns; a model the partner has not added is created and waits for approval. A fingerprint from the preview makes the save refuse a file whose result has changed since. */
  async addRestockCsv(token: string, file?: UploadedDocumentFile, fingerprint?: string, confirmedNew: NewModelPair[] = []) {
    const caller = await this.caller(token, 'installer.stock.manage');
    const { rows, content, models: saved } = await this.restockCsvRows(caller.partner.id, file);
    const review = await this.reviewRestock(caller.partner.id, rows, saved, confirmedNew);
    if (fingerprint && fingerprint !== restockFingerprint(content, review.accepted)) {
      throw new DevicePartnerStateError('Stock has changed since the preview. Preview the file again.');
    }
    return this.saveRestock(caller, review);
  }

  /** The platform waitlist, narrowed to requests for this partner's approved models. */
  async waitlistView(token: string) {
    const { partner } = await this.caller(token, 'installer.stock.read');
    return this.waitlistFor(partner.id);
  }

  /** One request with its offers; paid units are limited to this partner's own. */
  async waitlistRequest(token: string, id: string) {
    const { partner } = await this.caller(token, 'installer.stock.read');
    return this.partnerRequestDetail(partner.id, id);
  }

  /** Moves paid units whose automatic assignment failed to the customer who paid for them. */
  async assignWaitlistRequest(token: string, id: string, deviceIds: unknown) {
    const caller = await this.caller(token, 'installer.stock.manage');
    await this.partnerRequestDetail(caller.partner.id, id);
    const ids = Array.isArray(deviceIds) ? deviceIds.map(String) : [];
    if (!ids.length) fail('deviceIds', 'Select the paid devices to assign');
    const own = await this.repo.partnerDeviceIds(caller.partner.id, ids);
    if (own.size !== new Set(ids).size) throw new DevicePartnerNotFoundError();
    await this.waitlist.assign(id, ids, caller.userId);
    await this.audit(caller, 'installer.device_partner.waitlist_assigned', `${ids.length} paid devices assigned by hand`, 'device_stock_request', id);
    return this.partnerRequestDetail(caller.partner.id, id);
  }

  private async partnerRequestDetail(partnerId: string, id: string) {
    const { requests } = await this.waitlistFor(partnerId);
    const row = requests.find((r) => r.id === id);
    if (!row) throw new DevicePartnerNotFoundError();
    const detail = await this.waitlist.detail(id);
    const own = await this.repo.partnerDeviceIds(partnerId, detail.paidUnits.map((u) => u.id));
    return { ...row, offers: detail.offers.map(({ emailStatus: _e, emailError: _x, ...offer }) => offer), paidUnits: detail.paidUnits.filter((u) => own.has(u.id)) };
  }

  async installations(token: string, query: ListInstallationOrdersQuery) {
    const { partner } = await this.caller(token, 'installer.jobs.read');
    return this.orders.listForPartner(partner.id, query);
  }

  /** Puts one of the partner's own verified installers on a job for its stock, in place of the automatic pick. */
  async assignInstallation(token: string, orderId: string, installerId: unknown) {
    const caller = await this.caller(token, 'installer.team.manage');
    const id = typeof installerId === 'string' ? installerId.trim() : '';
    if (!id) fail('installerId', 'Pick an installer');
    if (!this.jobs) throw new DevicePartnerStateError('Job assignment is not available');
    const actor = { id: caller.userId, email: caller.email, role: 'DEVICE_PARTNER' };
    return this.jobs.assignForPartner(actor, caller.partner.id, orderId, id);
  }

  async installation(token: string, orderId: string) {
    const { partner } = await this.caller(token, 'installer.jobs.read');
    return this.orders.detailForPartner(partner.id, orderId);
  }

  private async restockCsvRows(partnerId: string, file?: UploadedDocumentFile) {
    if (!file?.buffer?.byteLength) fail('file', 'Attach a CSV file');
    const content = file!.buffer.toString('utf8');
    const [header, ...records] = csvRecords(content);
    const headers = (header?.values ?? []).map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '));
    const col = (name: keyof typeof RESTOCK_COLUMNS) => headers.findIndex((h) => (RESTOCK_COLUMNS[name] as readonly string[]).includes(h));
    const missing = (['manufacturer', 'model', 'imei'] as const).filter((c) => col(c) < 0);
    if (missing.length) fail('file', `Missing CSV columns: ${missing.join(', ')}`);
    if (!records.length || records.length > MAX_RESTOCK_ROWS) fail('file', `The CSV must have 1 to ${MAX_RESTOCK_ROWS} device rows`);
    const models = await this.repo.models({ partnerId });
    const byPair = new Map(models.map((m) => [manufacturerStockKey(m.manufacturer, m.model), m]));
    const cell = (r: (typeof records)[number], name: keyof typeof RESTOCK_COLUMNS) => (col(name) < 0 ? '' : (r.values[col(name)] ?? '').trim());
    const newModels = new Map<string, NonNullable<RestockRow['newModel']> & { raw: Partial<Record<keyof typeof RESTOCK_COLUMNS, string>> }>();
    const rows: RestockRow[] = records.map((r) => {
      const manufacturer = cell(r, 'manufacturer').slice(0, 80);
      const model = cell(r, 'model').slice(0, 80);
      const named = !!manufacturer && !!model;
      const key = manufacturerStockKey(manufacturer, model);
      const found = byPair.get(key);
      let newModel = named && !found ? newModels.get(key) : undefined;
      if (named && !found && !newModel) newModels.set(key, (newModel = { manufacturer, model, raw: {} }));
      for (const name of ['type', 'heartbeat', 'reporting', 'apn', 'server', 'wiring'] as const) {
        if (newModel && !newModel.raw[name] && cell(r, name)) newModel.raw[name] = cell(r, name);
      }
      return { line: r.line, named, model: found, newModel, imei: cell(r, 'imei') };
    });
    for (const m of newModels.values()) {
      try {
        m.details = this.csvModelDetails(m.raw);
      } catch (e) {
        if (!(e instanceof OnboardingValidationError)) throw e;
        m.problem = e.message;
      }
    }
    return { rows, content, models };
  }

  /** The optional model columns of a stock CSV, checked as the model form checks them. */
  private csvModelDetails(raw: Partial<Record<keyof typeof RESTOCK_COLUMNS, string>>): NewModelDetails {
    const commands = CSV_COMMANDS.filter((c) => raw[c.column]).map((c) => ({ name: c.name, command: raw[c.column], purpose: c.purpose }));
    return {
      deviceType: raw.type ? text('Type', raw.type, 1, 60) : 'GPS Tracker',
      wiringNotes: raw.wiring ? notes('Wiring notes', raw.wiring, 1, 4000) : null,
      commands: commands.length ? this.commands(commands) : [],
    };
  }

  /**
   * One reason per bad row: the model first, then the IMEI, then whether a new model may be added. A new model is
   * accepted when it is not close to a saved one, or the partner confirmed it is new. Of two equal IMEIs the first accepted one is kept.
   */
  private async reviewRestock(partnerId: string, rows: RestockRow[], saved: StoredPartnerModel[] = [], confirmedNew: NewModelPair[] = []) {
    const wellFormed = rows.filter((r) => /^\d{15}$/.test(r.imei)).map((r) => r.imei);
    const taken = await this.repo.existingImeis([...new Set(wellFormed)]);
    const confirmed = new Set(confirmedNew.map((p) => manufacturerStockKey(p.manufacturer, p.model)));
    const seen = new Set<string>();
    const fresh = new Set<string>();
    const issues: RestockIssue[] = [];
    const accepted: RestockRow[] = [];
    for (const r of rows) {
      const key = r.newModel ? manufacturerStockKey(r.newModel.manufacturer, r.newModel.model) : '';
      const like = r.newModel && !confirmed.has(key) ? similarModel(r.newModel, saved) : undefined;
      const code: RestockIssueCode | null = !r.named ? 'model_missing'
        : !r.model && !r.newModel ? 'model_unknown'
        : r.newModel?.problem ? 'model_details'
        : r.model && (r.model.status === 'rejected' || r.model.partnerId !== partnerId) ? 'model_not_approved'
        : !/^\d{15}$/.test(r.imei) ? 'imei_length'
        : !isLuhnValid(r.imei) ? 'imei_check_digit'
        : seen.has(r.imei) ? 'imei_duplicate'
        : taken.has(r.imei) ? 'imei_registered'
        : like ? 'model_similar'
        : r.newModel && !fresh.has(key) && fresh.size >= MAX_NEW_MODELS_PER_FILE ? 'too_many_new_models'
        : null;
      if (!code) {
        seen.add(r.imei);
        if (r.newModel) fresh.add(key);
        accepted.push(r);
        continue;
      }
      issues.push({
        line: r.line, imei: r.imei, code, reason: code === 'model_details' ? r.newModel!.problem! : RESTOCK_REASONS[code],
        ...(code === 'model_similar' ? { suggestion: { modelId: like!.id, manufacturer: like!.manufacturer, model: like!.model } } : {}),
      });
    }
    return { accepted, issues };
  }

  private async saveRestock(caller: PartnerCaller, review: { accepted: RestockRow[]; issues: RestockIssue[] }) {
    const empty = { added: 0, waitingApproval: 0, newModels: [] as ReturnType<typeof toModelView>[] };
    if (!review.accepted.length) return { ...empty, rejected: review.issues, rejectedCount: review.issues.length };
    const created = new Map<string, StoredPartnerModel>();
    for (const r of review.accepted.filter((x) => x.newModel)) {
      const key = manufacturerStockKey(r.newModel!.manufacturer, r.newModel!.model);
      if (!created.has(key)) created.set(key, await this.modelFromCsv(caller, r.newModel!, r.imei));
    }
    const modelOf = (r: RestockRow) => r.model ?? created.get(manufacturerStockKey(r.newModel!.manufacturer, r.newModel!.model))!;
    const restocks: StoredRestock[] = review.accepted.map((r) => ({
      id: randomUUID(), partnerId: caller.partner.id, partnerModelId: modelOf(r).id, imei: r.imei, status: 'pending',
      rejectionReason: null, reviewedBy: null, reviewedAt: null, createdAt: new Date(),
    }));
    await this.repo.insertRestocks(restocks);
    // Stock of an approved model needs no review of its own; the rest goes in when admin approves the model.
    const live = new Set(review.accepted.filter((r) => r.model?.status === 'approved').map((r) => r.imei));
    const toImport = restocks.filter((r) => live.has(r.imei));
    const { approved } = toImport.length
      ? await this.admin.importRestocks(await this.repo.restocks({ ids: toImport.map((r) => r.id), status: 'pending' }), caller.userId)
      : { approved: 0 };
    const waitingApproval = restocks.length - toImport.length;
    await this.audit(caller, 'installer.device_partner.restock_added',
      `${approved} units added to stock${waitingApproval ? `, ${waitingApproval} waiting for model approval` : ''}`, 'device_partner', caller.partner.id);
    const platform = await this.platformOf([...created.values()]);
    return {
      added: approved, waitingApproval, newModels: [...created.values()].map((m) => toModelView(m, undefined, platform(m.catalogId))),
      rejected: review.issues, rejectedCount: review.issues.length + toImport.length - approved,
    };
  }

  /** A model named only in a stock CSV: it waits for admin approval, and the partner completes its details meanwhile. */
  private async modelFromCsv(caller: PartnerCaller, pair: NonNullable<RestockRow['newModel']>, sampleImei: string) {
    const now = new Date();
    const model: StoredPartnerModel = {
      id: randomUUID(), partnerId: caller.partner.id, catalogId: null, brand: pair.manufacturer, manufacturer: pair.manufacturer, model: pair.model,
      ...pair.details!, features: [], setupSequence: [], sampleImei, photoKeys: [], status: 'waiting',
      version: 1, smsPasswordEnc: null, pendingRevision: null, revisionRejectionReason: null,
      rejectionReason: null, reviewedBy: null, reviewedAt: null, createdAt: now, updatedAt: now,
    };
    await this.repo.saveModel(model);
    await this.audit(caller, 'installer.device_partner.model_added', `Device model added from stock CSV: ${model.manufacturer} ${model.model}`, 'device_partner_model', model.id);
    return model;
  }

  /** Each still-waiting request carries its place in the queue for its model, which is offered stock oldest first. */
  private async waitlistFor(partnerId: string) {
    const approved = (await this.repo.models({ partnerId, status: 'approved' })).map((m) => ({ manufacturer: m.manufacturer, model: m.model }));
    const found = await this.waitlist.dashboard(approved);
    const queues = new Map<string, typeof found.requests>();
    for (const r of found.requests.filter((r) => r.waiting > 0 && !r.optedOut)) {
      const key = manufacturerStockKey(r.manufacturer ?? '', r.model ?? '');
      queues.set(key, [...(queues.get(key) ?? []), r]);
    }
    const position = new Map<string, number>();
    for (const queue of queues.values()) {
      const at = (r: (typeof queue)[number]) => (r.joinedAt ? new Date(r.joinedAt).getTime() : Number.POSITIVE_INFINITY);
      queue.sort((a, b) => at(a) - at(b) || a.id.localeCompare(b.id))
        .forEach((r, i) => position.set(r.id, i + 1));
    }
    return { ...found, requests: found.requests.map(({ partners: _p, supplier: _s, ...r }) => ({ ...r, position: position.get(r.id) ?? null })) };
  }

  /** Starts, replaces or withdraws the next version of an approved model, measured against the live one. */
  private async revise(model: StoredPartnerModel, details: ReturnType<PartnerPortalUseCases['modelDetails']>, input: PartnerModelInput) {
    const base = model.pendingRevision ?? model;
    const smsPasswordEnc = this.smsPassword(input, base.smsPasswordEnc);
    this.passwordCheck(details.commands, smsPasswordEnc);
    const sameAsLive = details.wiringNotes === model.wiringNotes && sameCommands(details.commands, model.commands)
      && JSON.stringify(details.setupSequence) === JSON.stringify(model.setupSequence)
      && (input.smsPassword === undefined ? smsPasswordEnc === model.smsPasswordEnc : false);
    const next: StoredPartnerModel = {
      ...model, revisionRejectionReason: sameAsLive ? model.revisionRejectionReason : null, updatedAt: new Date(),
      pendingRevision: sameAsLive ? null : {
        version: model.version + 1, wiringNotes: details.wiringNotes, commands: details.commands, setupSequence: details.setupSequence,
        smsPasswordEnc, submittedAt: new Date().toISOString(),
      },
    };
    await this.repo.saveModel(next);
    return next;
  }

  private passwordCheck(commands: StoredPartnerModel['commands'], smsPasswordEnc: string | null) {
    const problem = passwordProblem(commands, !!smsPasswordEnc);
    if (problem) fail('commands', problem);
  }

  /** The stored SMS password after this input: kept when left out, removed when blank, else encrypted. */
  private smsPassword(input: PartnerModelInput, current: string | null): string | null {
    if (input.smsPassword === undefined) return current;
    if (input.smsPassword === null || input.smsPassword === '') return null;
    if (typeof input.smsPassword !== 'string' || input.smsPassword.length > 64 || /\s/.test(input.smsPassword)) {
      return fail('smsPassword', 'smsPassword must be up to 64 characters with no spaces');
    }
    return this.cipher.encrypt(input.smsPassword).ciphertext;
  }

  private modelDetails(input: PartnerModelInput, current: StoredPartnerModel | null) {
    const pick = <T>(key: keyof PartnerModelInput, parse: (v: unknown) => T, fallback: T | undefined): T =>
      input[key] !== undefined || fallback === undefined ? parse(input[key]) : fallback;
    return {
      brand: pick('brand', (v) => text('brand', v, 1, 80), current?.brand),
      manufacturer: pick('manufacturer', (v) => text('manufacturer', v, 1, 80), current?.manufacturer),
      model: pick('model', (v) => text('model', v, 1, 80), current?.model),
      deviceType: pick('deviceType', (v) => text('deviceType', v, 1, 60), current?.deviceType),
      features: pick('features', (v) => this.features(v), current?.features),
      wiringNotes: pick('wiringNotes', (v) => (v == null || v === '' ? null : notes('wiringNotes', v, 1, 4000)), current ? current.wiringNotes : undefined),
      commands: pick('commands', (v) => this.commands(v), current?.commands),
      setupSequence: pick('setupSequence', (v) => this.steps(v), current?.setupSequence),
      sampleImei: pick('sampleImei', (v) => sampleImeiOf(v), current ? current.sampleImei : undefined),
    };
  }

  private features(value: unknown): PartnerModelFeature[] {
    if (value == null) return [];
    if (!Array.isArray(value)) return fail('features', 'features must be a list');
    const items = [...new Set(value.map((v) => String(v ?? '').trim()))];
    const unknown = items.filter((f) => !(PARTNER_MODEL_FEATURES as readonly string[]).includes(f));
    if (unknown.length) fail('features', `Unknown features: ${unknown.join(', ')}`);
    return items as PartnerModelFeature[];
  }

  private commands(value: unknown): StoredPartnerModel['commands'] {
    if (value == null) return [];
    if (!Array.isArray(value) || value.length > 50) return fail('commands', 'commands must be a list of up to 50');
    const commands = value.map((c: Record<string, unknown>) => ({
      name: text('commands.name', c?.name, 1, 80),
      command: text('commands.command', c?.command, 1, 500),
      purpose: this.purpose(c?.purpose, c?.command),
      ...(c?.description ? { description: text('commands.description', c.description, 1, 500) } : {}),
    }));
    if (commands.some((c) => isLocationCommand(c.command))) fail('commands', LOCATION_COMMAND_MESSAGE);
    const problem = typedIpProblem(commands);
    return problem ? fail('commands', problem) : commands;
  }

  /** Left out, it is inferred from the command text, so older clients keep working. */
  private purpose(value: unknown, command: unknown): CommandPurpose {
    if (value === 'location') return fail('commands.purpose', LOCATION_COMMAND_MESSAGE);
    if (value === undefined || value === null || value === '') return inferPurpose(typeof command === 'string' ? command : '');
    if (!isCommandPurpose(value)) return fail('commands.purpose', `commands.purpose must be one of: ${COMMAND_PURPOSES.join(', ')}`);
    return value;
  }

  private steps(value: unknown): string[] {
    if (value == null) return [];
    if (!Array.isArray(value) || value.length > 30) return fail('setupSequence', 'setupSequence must be a list of up to 30 steps');
    return value.map((s) => text('setupSequence', s, 1, 500));
  }

  private branding(value: unknown) {
    if (value === null) return null;
    if (typeof value !== 'object' || Array.isArray(value)) return fail('branding', 'branding must be an object');
    const out: Record<string, string> = {};
    for (const [key, color] of Object.entries(value as Record<string, unknown>)) {
      if (!(BRANDING_KEYS as readonly string[]).includes(key)) fail('branding', `Unknown branding field: ${key}`);
      if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) fail('branding', `${key} must be a hex colour like #1A2B3C`);
      out[key] = (color as string).toUpperCase();
    }
    return out;
  }

  private async profileView(partnerId: string) {
    const partner = (await this.repo.partner('id', partnerId))!;
    const kyc = await this.kyc.record('partner', partner.id);
    const logoUrl = partner.profile.logoKey
      ? await this.storage.createPresignedDownloadUrl({ key: partner.profile.logoKey, expiresIn: URL_TTL_SECONDS })
      : null;
    return {
      ...toPartnerView(partner, kyc.status),
      supportEmail: partner.profile.supportEmail ?? null,
      supportPhone: partner.profile.supportPhone ?? null,
      address: partner.profile.address ?? (kyc.fields.address as string | undefined) ?? null,
      ...contactNameParts(kyc.fields, partner.contactName),
      state: partner.profile.state ?? (kyc.fields.state as string | undefined) ?? null,
      city: partner.profile.city ?? (kyc.fields.city as string | undefined) ?? null,
      lga: partner.profile.lga ?? null,
      logoUrl,
      branding: partner.branding,
    };
  }

  private async scan(field: string, name: string, mimeType: string, buffer: Buffer) {
    const refusal = scanRefusal(await this.scanner.scan(name, mimeType, buffer), this.config.fleet.documentScanRequired);
    if (refusal) fail(field, `The file was refused: ${refusal}`);
  }

  private async ownModel(partnerId: string, id: string) {
    const model = await this.repo.model(id).catch(() => null);
    if (model?.partnerId !== partnerId) throw new DevicePartnerNotFoundError();
    return model;
  }

  private caller(token: string, permission: PermissionKey, setup = false) {
    return requirePartner({ tokens: this.tokens, access: this.access, users: this.users, repo: this.repo }, token, permission, setup);
  }

  private actor(caller: PartnerCaller): Staff {
    return { id: caller.userId, email: caller.email, role: 'DEVICE_PARTNER' };
  }

  private audit(caller: PartnerCaller, action: string, summary: string, entityType: string, entityId: string) {
    return this.activity.record({
      tenantId: SYSTEM_TENANT_ID, service: 'auth', action, entityType, entityId, summary,
      actorId: caller.userId, actorRole: 'DEVICE_PARTNER', actorEmail: caller.email, metadata: { partnerId: caller.partner.id },
    });
  }
}
