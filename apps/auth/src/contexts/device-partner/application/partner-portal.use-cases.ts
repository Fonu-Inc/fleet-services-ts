import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PermissionKey } from '@shared/access';
import { AppConfigService } from '@shared/config';
import { SecretCipherService } from '@shared/crypto';
import { isLuhnValid } from '@shared/devices';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { ObjectStorageService } from '@shared/object-storage';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { OnboardingValidationError, validateBusinessEmail, validateNigerianPhone } from '@auth/onboarding/domain/onboarding-application.validation';
import type { UploadedDocumentFile } from '@auth/onboarding/domain/onboarding-document-file';
import { requireAddressLine } from '@shared/nigeria';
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
import { AccessResolver } from '../../../access-resolver';
import { ActivityLogService } from '../../../activity-log.service';
import {
  DevicePartnerNotFoundError, DevicePartnerStateError, PARTNER_MODEL_FEATURES,
  type DevicePartnerProfile, type PartnerModelFeature, type PartnerModelStatus, type StoredPartnerModel, type StoredRestock,
} from '../domain/device-partner';
import { DevicePartnerRepository, type PartnerUnitState } from '../infrastructure/device-partner.repository';
import { AdminDevicePartnersUseCases } from './admin-device-partners.use-cases';
import { KycService } from './kyc.service';
import { requirePartner, type PartnerCaller } from './partner-caller';
import { toModelView, toPartnerView } from './partner-views';

const MAX_RESTOCK_ROWS = 5000;
const MAX_MODEL_PHOTOS = 6;
const URL_TTL_SECONDS = 300;
const BRANDING_KEYS = ['primaryColor', 'secondaryColor', 'accentColor'] as const;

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
export type RestockRowInput = { modelId?: unknown; imei?: unknown };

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
  ) {}

  async getStarted(token: string) {
    const { partner } = await this.caller(token, 'installer.profile.read', true);
    const kyc = this.kyc.view(await this.kyc.record('partner', partner.id));
    const [models, team] = await Promise.all([this.repo.models({ partnerId: partner.id }), this.installers.listForPartner(partner.id, { limit: 1 })]);
    const steps = {
      kyc: kyc.status === 'verified',
      models: models.some((m) => m.status === 'approved'),
      installers: team.summary.active > 0,
    };
    return { partner: toPartnerView(partner, kyc.status), kyc, steps, ready: Object.values(steps).every(Boolean) };
  }

  async profile(token: string) {
    const { partner } = await this.caller(token, 'installer.profile.read', true);
    return this.profileView(partner.id);
  }

  async updateProfile(token: string, input: { supportEmail?: unknown; supportPhone?: unknown; address?: unknown; branding?: unknown }) {
    const { partner } = await this.caller(token, 'installer.profile.manage', true);
    const profile: DevicePartnerProfile = { ...partner.profile };
    if (input.supportEmail !== undefined) profile.supportEmail = input.supportEmail ? validateBusinessEmail(input.supportEmail) : null;
    if (input.supportPhone !== undefined) profile.supportPhone = input.supportPhone ? validateNigerianPhone(input.supportPhone, 'supportPhone') : null;
    if (input.address !== undefined) profile.address = input.address ? requireAddressLine(input.address, 'address') : null;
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
    if (partner.profile.logoKey) await this.storage.deleteObject(partner.profile.logoKey, 'private').catch(() => undefined);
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
    const [team, { models, items, totals }, waitlist, active] = await Promise.all([
      this.installers.listForPartner(partner.id, { limit: 1 }),
      this.stockOf(partner.id),
      this.waitlistFor(partner.id),
      this.orders.listForPartner(partner.id, { statuses: [...ACTIVE_JOB_STATUSES], limit: 1 }),
    ]);
    const free = new Map(items.map((i) => [i.model.id, i.available]));
    const alerts = [
      ...models.filter((m) => m.status === 'rejected').map((m) => ({ type: 'model_rejected', modelId: m.id, message: `${m.manufacturer} ${m.model} was rejected: ${m.rejectionReason ?? ''}`.trim() })),
      ...models.filter((m) => m.status === 'approved' && !free.get(m.id)).map((m) => ({ type: 'out_of_stock', modelId: m.id, message: `${m.manufacturer} ${m.model} has no units available` })),
      ...(waitlist.counts.unitsStillNeeded > 0 ? [{ type: 'waitlist', modelId: null, message: `${waitlist.counts.unitsStillNeeded} units are waited for on your models` }] : []),
    ];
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

  async inviteInstaller(token: string, input: CreateInstallerInput) {
    const caller = await this.caller(token, 'installer.team.manage');
    return this.installers.inviteForPartner(this.actor(caller), caller.partner.id, input);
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
    return { items: models.map((m) => toModelView(m, free.get(m.id) ?? 0)) };
  }

  async getModel(token: string, id: string) {
    const { partner } = await this.caller(token, 'installer.models.read');
    const model = await this.ownModel(partner.id, id);
    const photoUrls = await Promise.all(model.photoKeys.map((key) => this.storage.createPresignedDownloadUrl({ key, expiresIn: URL_TTL_SECONDS })));
    return { ...toModelView(model), photoUrls };
  }

  /** New models wait for Platform Admin approval; stock can only be added for approved ones. */
  async createModel(token: string, input: PartnerModelInput) {
    const caller = await this.caller(token, 'installer.models.manage');
    const details = this.modelDetails(input, null);
    if (await this.repo.modelByPair(caller.partner.id, details.manufacturer, details.model)) {
      throw new DevicePartnerStateError('You have already added this manufacturer and model');
    }
    const now = new Date();
    const model: StoredPartnerModel = {
      id: randomUUID(), partnerId: caller.partner.id, catalogId: null, ...details, photoKeys: [], status: 'waiting',
      version: 1, smsPasswordEnc: this.smsPassword(input, null), pendingRevision: null, revisionRejectionReason: null,
      rejectionReason: null, reviewedBy: null, reviewedAt: null, createdAt: now, updatedAt: now,
    };
    await this.repo.saveModel(model);
    await this.audit(caller, 'installer.device_partner.model_added', `Device model added: ${model.manufacturer} ${model.model}`, 'device_partner_model', model.id);
    return toModelView(model);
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
    if (model.status === 'approved') return toModelView(await this.revise(model, details, input));
    const clash = await this.repo.modelByPair(caller.partner.id, details.manufacturer, details.model);
    if (clash && clash.id !== model.id) throw new DevicePartnerStateError('You have already added this manufacturer and model');
    const next: StoredPartnerModel = {
      ...model, ...details, smsPasswordEnc: this.smsPassword(input, model.smsPasswordEnc), updatedAt: new Date(),
      status: 'waiting', rejectionReason: null, reviewedBy: null, reviewedAt: null,
    };
    await this.repo.saveModel(next);
    return toModelView(next);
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
    return toModelView(next);
  }

  async removeModelPhoto(token: string, id: string, index: number) {
    const caller = await this.caller(token, 'installer.models.manage');
    const model = await this.ownModel(caller.partner.id, id);
    const key = model.photoKeys[index];
    if (!key) throw new DevicePartnerNotFoundError();
    const next = { ...model, photoKeys: model.photoKeys.filter((_, i) => i !== index), updatedAt: new Date() };
    await this.repo.saveModel(next);
    await this.storage.deleteObject(key, 'private').catch(() => this.logger.warn(`partner_model_photo_orphaned:${key}`));
    return toModelView(next);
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
      };
    });
    const totals = items.reduce((a, i) => ({
      pending: a.pending + i.pending, available: a.available + i.available, held: a.held + i.held, deployed: a.deployed + i.deployed,
    }), { pending: 0, available: 0, held: 0, deployed: 0 });
    return { models, items, totals };
  }

  async units(token: string, query: { state?: PartnerUnitState; modelId?: string; search?: string; page?: number; limit?: number }) {
    const { partner } = await this.caller(token, 'installer.stock.read');
    const page = paging(query);
    return { ...(await this.repo.units(partner.id, query, page)), ...page };
  }

  /** The units now with customers. */
  async assignedDevices(token: string, query: { modelId?: string; search?: string; page?: number; limit?: number }) {
    const { partner } = await this.caller(token, 'installer.devices.read');
    const page = paging(query);
    return { ...(await this.repo.units(partner.id, { ...query, state: 'deployed' }, page)), ...page };
  }

  /** Adds units for Platform Admin to approve. The whole batch is refused if any row is wrong. */
  async addRestock(token: string, rows: unknown) {
    const caller = await this.caller(token, 'installer.stock.manage');
    if (!Array.isArray(rows) || !rows.length || rows.length > MAX_RESTOCK_ROWS) fail('rows', `rows must list 1 to ${MAX_RESTOCK_ROWS} units`);
    const models = new Map((await this.repo.models({ partnerId: caller.partner.id })).map((m) => [m.id, m]));
    return this.restock(caller, (rows as RestockRowInput[]).map((r, i) => ({
      line: i + 1, model: models.get(String(r?.modelId ?? '')), imei: String(r?.imei ?? '').trim(),
    })));
  }

  /** CSV with manufacturer, model and imei columns. */
  async addRestockCsv(token: string, file?: UploadedDocumentFile) {
    const caller = await this.caller(token, 'installer.stock.manage');
    if (!file?.buffer?.byteLength) fail('file', 'Attach a CSV file');
    const [header, ...records] = csvRecords(file!.buffer.toString('utf8'));
    const headers = (header?.values ?? []).map((h) => h.trim().toLowerCase());
    const col = (name: string) => headers.indexOf(name);
    const missing = ['manufacturer', 'model', 'imei'].filter((c) => col(c) < 0);
    if (missing.length) fail('file', `Missing CSV columns: ${missing.join(', ')}`);
    if (!records.length || records.length > MAX_RESTOCK_ROWS) fail('file', `The CSV must have 1 to ${MAX_RESTOCK_ROWS} device rows`);
    const models = await this.repo.models({ partnerId: caller.partner.id });
    const byPair = new Map(models.map((m) => [manufacturerStockKey(m.manufacturer, m.model), m]));
    return this.restock(caller, records.map((r) => ({
      line: r.line, model: byPair.get(manufacturerStockKey(r.values[col('manufacturer')] ?? '', r.values[col('model')] ?? '')),
      imei: (r.values[col('imei')] ?? '').trim(),
    })));
  }

  /** The platform waitlist, narrowed to requests for this partner's approved models. */
  async waitlistView(token: string) {
    const { partner } = await this.caller(token, 'installer.stock.read');
    return this.waitlistFor(partner.id);
  }

  async installations(token: string, query: ListInstallationOrdersQuery) {
    const { partner } = await this.caller(token, 'installer.jobs.read');
    return this.orders.listForPartner(partner.id, query);
  }

  async installation(token: string, orderId: string) {
    const { partner } = await this.caller(token, 'installer.jobs.read');
    return this.orders.detailForPartner(partner.id, orderId);
  }

  private async restock(caller: PartnerCaller, rows: { line: number; model?: StoredPartnerModel; imei: string }[]) {
    const issues: { line: number; reason: string }[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      if (!r.model) issues.push({ line: r.line, reason: 'Unknown device model' });
      else if (r.model.status !== 'approved') issues.push({ line: r.line, reason: 'Model not approved' });
      if (!/^\d{15}$/.test(r.imei)) issues.push({ line: r.line, reason: 'IMEI must be exactly 15 digits' });
      else if (!isLuhnValid(r.imei)) issues.push({ line: r.line, reason: 'IMEI fails the check-digit test' });
      else if (seen.has(r.imei)) issues.push({ line: r.line, reason: 'IMEI appears twice in this upload' });
      seen.add(r.imei);
    }
    const taken = await this.repo.existingImeis([...seen].filter((imei) => /^\d{15}$/.test(imei)));
    for (const r of rows) if (taken.has(r.imei)) issues.push({ line: r.line, reason: 'IMEI is already registered' });
    if (issues.length) {
      issues.sort((a, b) => a.line - b.line);
      fail('rows', `Fix these rows and upload again: ${issues.slice(0, 20).map((i) => `line ${i.line}: ${i.reason}`).join('; ')}`);
    }
    const restocks: StoredRestock[] = rows.map((r) => ({
      id: randomUUID(), partnerId: caller.partner.id, partnerModelId: r.model!.id, imei: r.imei, status: 'pending',
      rejectionReason: null, reviewedBy: null, reviewedAt: null, createdAt: new Date(),
    }));
    await this.repo.insertRestocks(restocks);
    // The model is approved, so its stock needs no review of its own.
    const { approved } = await this.admin.importRestocks(
      await this.repo.restocks({ ids: restocks.map((r) => r.id), status: 'pending' }), caller.userId);
    await this.audit(caller, 'installer.device_partner.restock_added', `${approved} units added to stock`, 'device_partner', caller.partner.id);
    return { added: approved };
  }

  private async waitlistFor(partnerId: string) {
    const approved = (await this.repo.models({ partnerId, status: 'approved' })).map((m) => ({ manufacturer: m.manufacturer, model: m.model }));
    return this.waitlist.dashboard(approved);
  }

  /** Starts, replaces or withdraws the next version of an approved model, measured against the live one. */
  private async revise(model: StoredPartnerModel, details: ReturnType<PartnerPortalUseCases['modelDetails']>, input: PartnerModelInput) {
    const base = model.pendingRevision ?? model;
    const smsPasswordEnc = this.smsPassword(input, base.smsPasswordEnc);
    const sameAsLive = details.wiringNotes === model.wiringNotes && JSON.stringify(details.commands) === JSON.stringify(model.commands)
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
    return value.map((c: Record<string, unknown>) => ({
      name: text('commands.name', c?.name, 1, 80),
      command: text('commands.command', c?.command, 1, 500),
      ...(c?.description ? { description: text('commands.description', c.description, 1, 500) } : {}),
    }));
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
      address: partner.profile.address ?? null,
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
