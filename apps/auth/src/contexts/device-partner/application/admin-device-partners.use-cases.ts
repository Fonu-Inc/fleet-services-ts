import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { PermissionKey } from '@shared/access';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { ObjectStorageService } from '@shared/object-storage';
import { isLocationCommand, missingPurposesMessage, missingRequiredPurposes } from '@shared/devices';
import { Role } from '@shared/rbac';
import {
  AUTH_NOTIFIER, EmailTakenError, ID_GENERATOR, INVITE_REPOSITORY, SESSION_STORE, TOKEN_SERVICE, USER_REPOSITORY,
} from '@auth/session';
import type { AuthNotifier } from '@auth/session/domain/ports/auth-notifier.port';
import type { IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import type { InviteRepository } from '@auth/session/domain/ports/invite-repository.port';
import type { SessionStore } from '@auth/session/domain/ports/session-store.port';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { OnboardingValidationError, validateNigerianPhone } from '@auth/onboarding/domain/onboarding-application.validation';
import { INSTALLER_REPOSITORY, type InstallerRepository } from '@auth/installation/domain/installer.repository';
import { installerEmail, personName } from '@auth/installation/application/use-cases/support/installer-admin.support';
import { requireStaff, type Staff } from '@auth/installation/application/use-cases/support/platform-staff';
import {
  DEVICE_MODEL_CATALOG_REPOSITORY, type DeviceModelCatalogRepository, type SystemDeviceFeatureKey,
} from '@auth/device-catalog/domain/device-model-catalog.repository';
import { FLEET_STOCK_PORT, type FleetStockPort } from '@auth/device-stock/domain/fleet-stock.port';
import { DeviceStockWaitlistRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository';
import { AccessResolver } from '../../../access-resolver';
import { ActivityLogService } from '../../../activity-log.service';
import {
  DevicePartnerNotFoundError, DevicePartnerStateError, passwordProblem, typedIpProblem,
  type DevicePartnerStatus, type PartnerModelStatus, type RestockStatus, type StoredDevicePartner, type StoredPartnerModel,
} from '../domain/device-partner';
import { DevicePartnerRepository, type DevicePartnerListFilter, type KycSubmissionFilter } from '../infrastructure/device-partner.repository';
import { isKycFailed, type KycSubject } from '../domain/kyc';
import { OwnerOperatorIdChecksAdmin } from '@auth/onboarding/application/owner-operator-id-checks.admin';
import { KycService } from './kyc.service';
import { toModelView, toPartnerView } from './partner-views';
import { ModelSetupValuesService } from '@auth/installation/application/services/model-setup-values.service';
import { applyVerifiedInstallerKyc } from './installer-kyc.use-cases';
import { InviteGate } from '../../../invite-gate';

const INVITE_TTL_MS = 72 * 60 * 60 * 1000;
const LOGO_URL_TTL_SECONDS = 300;
const FEATURE_TO_CATALOG: Record<string, SystemDeviceFeatureKey> = { obd: 'obd2', fuel_monitoring: 'fuel', sos: 'sos' };

export type InviteDevicePartnerInput = { fullName?: unknown; companyName?: unknown; email?: unknown; phoneNumber?: unknown };
export type UpdateDevicePartnerInput = Partial<InviteDevicePartnerInput>;

const companyNameOf = (value: unknown): string => {
  const companyName = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (companyName.length < 2 || companyName.length > 160) throw new OnboardingValidationError('companyName', 'companyName must be between 2 and 160 characters');
  return companyName;
};

const reasonOf = (value: unknown): string => {
  const reason = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (reason.length < 3 || reason.length > 500) throw new OnboardingValidationError('reason', 'reason must be between 3 and 500 characters');
  return reason;
};

/** Platform Admin's side of device partners: invites, suspensions, KYC decisions, and model and restock approval. */
@Injectable()
export class AdminDevicePartnersUseCases {
  private readonly logger = new Logger(AdminDevicePartnersUseCases.name);

  constructor(
    @Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository,
    @Inject(ObjectStorageService) private readonly storage: ObjectStorageService,
    @Inject(KycService) private readonly kyc: KycService,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(INVITE_REPOSITORY) private readonly invites: InviteRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(SESSION_STORE) private readonly sessions: SessionStore,
    @Inject(AUTH_NOTIFIER) private readonly notifier: AuthNotifier,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(AccessResolver) private readonly access: AccessResolver,
    @Inject(ActivityLogService) private readonly activity: ActivityLogService,
    @Inject(DEVICE_MODEL_CATALOG_REPOSITORY) private readonly catalog: DeviceModelCatalogRepository,
    @Inject(FLEET_STOCK_PORT) private readonly fleet: FleetStockPort,
    @Inject(DeviceStockWaitlistRepository) private readonly stock: DeviceStockWaitlistRepository,
    @Optional() @Inject(OwnerOperatorIdChecksAdmin) private readonly ownerOperators?: OwnerOperatorIdChecksAdmin,
    @Optional() @Inject(InviteGate) private readonly inviteGate?: InviteGate,
    @Optional() @Inject(ModelSetupValuesService) private readonly setupValues?: ModelSetupValuesService,
  ) {}

  private async platformOf(models: { catalogId: string | null }[]) {
    if (!this.setupValues) return () => [];
    return this.setupValues.forCatalogIds(models.map((m) => m.catalogId));
  }


  async list(token: string, query: DevicePartnerListFilter & { page?: number; limit?: number }) {
    await this.staff(token, 'admin.device_partners.read');
    const page = Math.max(1, Math.floor(query.page ?? 1));
    const limit = Math.min(100, Math.max(1, Math.floor(query.limit ?? 20)));
    const found = await this.repo.listPartners(query, { page, limit });
    const kyc = await this.repo.kycStatuses('partner', found.items.map((p) => p.id));
    const c = found.counts;
    return {
      summary: {
        total: (c.invited ?? 0) + (c.active ?? 0) + (c.suspended ?? 0) + (c.terminated ?? 0),
        active: c.active ?? 0, invited: c.invited ?? 0, suspended: c.suspended ?? 0, terminated: c.terminated ?? 0,
      },
      items: found.items.map((p) => toPartnerView(p, kyc.get(p.id) ?? 'not_started')),
      page, limit, total: found.total,
    };
  }

  async get(token: string, id: string) {
    await this.staff(token, 'admin.device_partners.read');
    const partner = await this.found(id);
    const record = await this.kyc.record('partner', partner.id);
    const logoUrl = partner.profile.logoKey
      ? await this.storage.createPresignedDownloadUrl({ key: partner.profile.logoKey, expiresIn: LOGO_URL_TTL_SECONDS })
      : null;
    return { ...toPartnerView(partner, record.status), logoUrl, kyc: await this.kyc.adminView(record) };
  }

  async invite(token: string, input: InviteDevicePartnerInput) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    await this.inviteGate?.assertOpen('partners');
    const email = installerEmail(input.email);
    const companyName = companyNameOf(input.companyName);
    const contactName = personName('fullName', input.fullName);
    const phoneNumber = validateNigerianPhone(input.phoneNumber, 'phoneNumber');
    await this.assertEmailFree(email);
    const now = new Date();
    const partner: StoredDevicePartner = {
      id: randomUUID(), userId: null, companyName, contactName, email, phoneNumber, status: 'invited',
      profile: {}, branding: null, invitedBy: staff.id, createdAt: now, updatedAt: now,
    };
    await this.repo.savePartner(partner);
    await this.sendInvite(partner, staff.id);
    await this.audit(staff, 'system.device_partner.invited', 'Device partner invited', partner);
    return toPartnerView(partner, 'not_started');
  }

  /** The email can change only while the invite is unaccepted, since it is the partner's sign-in identity after that. */
  async update(token: string, id: string, input: UpdateDevicePartnerInput) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    const partner = await this.found(id);
    if (partner.status === 'terminated') throw new DevicePartnerStateError('A terminated partner cannot be edited');
    const next: StoredDevicePartner = {
      ...partner,
      companyName: input.companyName === undefined ? partner.companyName : companyNameOf(input.companyName),
      contactName: input.fullName === undefined ? partner.contactName : personName('fullName', input.fullName),
      phoneNumber: input.phoneNumber === undefined ? partner.phoneNumber : validateNigerianPhone(input.phoneNumber, 'phoneNumber'),
      updatedAt: new Date(),
    };
    const email = input.email === undefined ? partner.email : installerEmail(input.email);
    const emailChanged = email !== partner.email;
    if (emailChanged) {
      if (partner.userId || partner.status !== 'invited') {
        throw new OnboardingValidationError('email', 'The email can only be changed before the partner accepts the invite');
      }
      await this.assertEmailFree(email);
      const invite = await this.invites.findByEmail(partner.email, 'partner');
      if (invite?.role === Role.DEVICE_PARTNER && invite.status === 'pending') await this.invites.deleteById(invite.id);
      next.email = email;
    }
    await this.repo.savePartner(next, emailChanged);
    if (emailChanged) await this.sendInvite(next, staff.id);
    await this.audit(staff, 'system.device_partner.updated', 'Device partner updated', next);
    return toPartnerView(next, (await this.kyc.record('partner', id)).status);
  }

  /** Ends the partner's sessions; its installers stop receiving offers and its stock stops being picked. */
  async suspend(token: string, id: string) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    const partner = await this.found(id);
    if (partner.status === 'suspended') throw new DevicePartnerStateError('This partner is already suspended');
    if (partner.status === 'terminated') throw new DevicePartnerStateError('This partner is terminated');
    const next = await this.setStatus(partner, 'suspended');
    await this.closeAccess(partner);
    await this.audit(staff, 'system.device_partner.suspended', 'Device partner suspended', next);
    return toPartnerView(next, (await this.kyc.record('partner', id)).status);
  }

  /** Final: like suspend, but the partner cannot be reactivated. Its installers keep their partner link and get no jobs. */
  async terminate(token: string, id: string) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    const partner = await this.found(id);
    if (partner.status === 'terminated') throw new DevicePartnerStateError('This partner is already terminated');
    const next = await this.setStatus(partner, 'terminated');
    await this.closeAccess(partner);
    await this.audit(staff, 'system.device_partner.terminated', 'Device partner terminated', next);
    return toPartnerView(next, (await this.kyc.record('partner', id)).status);
  }

  private async closeAccess(partner: StoredDevicePartner) {
    if (partner.userId) {
      await this.users.updateAccountStatus(partner.userId, 'disabled');
      await this.sessions.deleteAllForUser(partner.userId);
    } else {
      const invite = await this.invites.findByEmail(partner.email, 'partner');
      if (invite?.role === Role.DEVICE_PARTNER && invite.status === 'pending') await this.invites.deleteById(invite.id);
    }
  }

  async reactivate(token: string, id: string) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    const partner = await this.found(id);
    if (partner.status !== 'suspended') throw new DevicePartnerStateError('Only a suspended partner can be reactivated');
    const next = await this.setStatus(partner, partner.userId ? 'active' : 'invited');
    if (partner.userId) await this.users.updateAccountStatus(partner.userId, 'enabled');
    else await this.sendInvite(next, staff.id);
    await this.audit(staff, 'system.device_partner.reactivated', 'Device partner reactivated', next);
    return toPartnerView(next, (await this.kyc.record('partner', id)).status);
  }

  async resendInvite(token: string, id: string) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    await this.inviteGate?.assertOpen('partners');
    const partner = await this.found(id);
    if (partner.status !== 'invited') throw new DevicePartnerStateError('Only an invited partner can be sent a new invite');
    await this.sendInvite(partner, staff.id);
    await this.audit(staff, 'system.device_partner.invite_resent', 'Device partner invite resent', partner);
    return toPartnerView(partner, 'not_started');
  }

  async kycDocument(token: string, subject: KycSubject, id: string, type: string) {
    await this.staff(token, 'admin.device_partners.read');
    if (subject === 'partner') await this.found(id);
    else if (!(await this.installers.findById(id))) throw new DevicePartnerNotFoundError();
    return { url: await this.kyc.documentUrl(subject, id, type) };
  }

  async kycSubmissions(token: string, query: KycReviewFilter & { page?: number; limit?: number }) {
    await this.staff(token, 'admin.device_partners.read');
    const page = Math.max(1, Math.floor(query.page ?? 1));
    const limit = Math.min(100, Math.max(1, Math.floor(query.limit ?? 20)));
    const { subjectType, subjectId, ...filter } = query;
    const applicantType = subjectType === 'owner_operator' || subjectType === 'enterprise' ? subjectType : undefined;
    const applicantsOnly = applicantType !== undefined || subjectId !== undefined;
    const owners = subjectType === undefined || applicantType ? this.ownerOperators : undefined;
    if (!owners) {
      if (applicantType || subjectType === 'owner_operator' || subjectType === 'enterprise') {
        return { summary: emptyKycSummary(), items: [], page, limit, total: 0 };
      }
      const found = await this.repo.kycSubmissions({ ...filter, subjectType }, { page, limit });
      return { summary: found.summary, items: await this.withLiveness(found.items), page, limit, total: found.total };
    }

    // Both sources are sorted newest first, so the first page * limit of each holds the whole page.
    const window = page * limit;
    const [partners, failures] = await Promise.all([
      applicantsOnly
        ? { summary: emptyKycSummary(), items: [], total: 0 }
        : this.repo.kycSubmissions(filter, { page: 1, limit: window }),
      owners.list({ statuses: filter.statuses, q: filter.q, from: filter.from, to: filter.to, applicantType, applicationId: subjectId }, window),
    ]);
    const items = [...await this.withLiveness(partners.items), ...failures.items]
      .sort((a, b) => (b.submittedAt ?? '').localeCompare(a.submittedAt ?? ''))
      .slice((page - 1) * limit, window);
    // Applicants count once each, however many ID cards and licences they uploaded.
    const summary = { ...emptyKycSummary(), ...partners.summary };
    const { counts } = failures;
    summary.total += counts.failed + counts.manual_review + counts.verified;
    summary.failed += counts.failed;
    summary.rejected += counts.failed;
    summary.manual_review += counts.manual_review;
    summary.verified += counts.verified;
    return { summary, items, page, limit, total: partners.total + failures.total };
  }

  /** Each row with its liveness result: the partner's contact person or the installer. */
  private async withLiveness(items: FoundKycSubmission[]) {
    const idsOf = (subject: KycSubject) => items.filter((item) => item.kyc.subjectType === subject).map((item) => item.kyc.subjectId);
    const [partner, installer] = await Promise.all([
      this.kyc.livenessViews('partner', idsOf('partner')),
      this.kyc.livenessViews('installer', idsOf('installer')),
    ]);
    const views = { partner, installer };
    return items.map((item) => ({ ...toKycSubmission(item), liveness: views[item.kyc.subjectType].get(item.kyc.subjectId)! }));
  }

  /** A short-lived link to the ID card one owner-operator attempt uploaded. */
  async ownerOperatorIdCheckFile(token: string, id: string) {
    await this.staff(token, 'admin.device_partners.read');
    const link = await this.ownerOperators?.fileLink(id);
    if (!link) throw new DevicePartnerNotFoundError();
    return link;
  }

  /** Lets an owner operator whose ID card failed the upload checks continue with it. */
  async verifyOwnerOperatorIdCheck(token: string, id: string) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    if (!this.ownerOperators) throw new DevicePartnerNotFoundError();
    const result = await this.ownerOperators.verify(id, { id: staff.id, email: staff.email });
    if (result.kind === 'not_found') throw new DevicePartnerNotFoundError();
    if (result.kind === 'superseded') throw new DevicePartnerStateError('A newer ID card upload replaced this one');
    await this.activity.record({
      tenantId: SYSTEM_TENANT_ID, service: 'auth', action: 'system.kyc.owner_operator_verified', entityType: 'onboarding_application',
      entityId: result.check.applicationId, summary: 'Owner operator ID card verified', actorId: staff.id, actorRole: staff.role,
      actorEmail: staff.email, metadata: { checkId: id, reason: result.check.reason },
    });
    return result.item;
  }

  /** A short-lived link to the vehicle licence one applicant attempt uploaded. */
  async vehicleCheckFile(token: string, id: string) {
    await this.staff(token, 'admin.device_partners.read');
    const link = await this.ownerOperators?.vehicleFileLink(id);
    if (!link) throw new DevicePartnerNotFoundError();
    return link;
  }

  /** Lets an applicant whose vehicle licence failed the upload checks continue with it. */
  async verifyVehicleCheck(token: string, id: string) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    if (!this.ownerOperators) throw new DevicePartnerNotFoundError();
    const result = await this.ownerOperators.verifyVehicle(id, { id: staff.id, email: staff.email });
    if (result.kind === 'not_found') throw new DevicePartnerNotFoundError();
    if (result.kind === 'superseded') throw new DevicePartnerStateError('A newer vehicle licence upload replaced this one');
    await this.activity.record({
      tenantId: SYSTEM_TENANT_ID, service: 'auth', action: 'system.kyc.vehicle_verified', entityType: 'onboarding_application',
      entityId: result.check.applicationId, summary: `Vehicle licence for ${result.check.registrationNumber} verified`, actorId: staff.id,
      actorRole: staff.role, actorEmail: staff.email, metadata: { checkId: id, vehicleId: result.check.vehicleId, reason: result.check.reason },
    });
    return result.item;
  }

  async installerKyc(token: string, id: string) {
    await this.staff(token, 'admin.device_partners.read');
    const installer = await this.installers.findById(id);
    if (!installer) throw new DevicePartnerNotFoundError();
    return this.kyc.adminView(await this.kyc.record('installer', id), {
      firstName: installer.firstName, lastName: installer.lastName, email: installer.email, phoneNumber: installer.phoneNumber,
    });
  }

  /** For KYC the provider sent to manual review. */
  async decideKyc(token: string, subject: KycSubject, id: string, approve: boolean, reason?: unknown) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    if (subject === 'partner') await this.found(id);
    else if (!(await this.installers.findById(id))) throw new DevicePartnerNotFoundError();
    const record = await this.kyc.decide(subject, id, approve, approve ? null : reasonOf(reason), {
      kind: 'admin', id: staff.id, email: staff.email,
    });
    await applyVerifiedInstallerKyc(this.installers, record);
    await this.activity.record({
      tenantId: SYSTEM_TENANT_ID, service: 'auth', action: `system.kyc.${approve ? 'approved' : 'rejected'}`, entityType: subject,
      entityId: id, summary: `KYC ${approve ? 'approved' : 'rejected'}`, actorId: staff.id, actorRole: staff.role, actorEmail: staff.email,
      metadata: { subject, reason: record.decisionReason },
    });
    return this.kyc.adminView(record);
  }

  async models(token: string, status?: PartnerModelStatus) {
    await this.staff(token, 'admin.device_partners.read');
    // A draft is still the partner's own: admin sees a model once it is sent for approval.
    const models = (await this.repo.models({ status })).filter((m) => m.status !== 'draft');
    const platform = await this.platformOf(models);
    return { items: models.map((m) => ({ ...toModelView(m, undefined, platform(m.catalogId)), partner: { id: m.partnerId, companyName: m.companyName } })) };
  }

  /** One model with short-lived links to its photos, for the review dialog. */
  async model(token: string, id: string) {
    await this.staff(token, 'admin.device_partners.read');
    const model = await this.foundModel(id);
    const partner = await this.found(model.partnerId);
    const photoUrls = await Promise.all(model.photoKeys.map((key) => this.storage.createPresignedDownloadUrl({ key, expiresIn: 300 })));
    return { ...toModelView(model, undefined, (await this.platformOf([model]))(model.catalogId)), partner: { id: partner.id, companyName: partner.companyName }, photoUrls };
  }

  /**
   * Sets a model's own intervals, heartbeat or APN; null resets a key to the recommended value. The id is a partner model
   * (its catalogue entry is changed) or a catalogue model.
   */
  async setPlatformValues(token: string, id: string, input: Record<string, unknown>) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    if (!this.setupValues) throw new DevicePartnerStateError('Platform values are not available here');
    const partnerModel = await this.repo.model(id);
    if (partnerModel && !partnerModel.catalogId) throw new DevicePartnerStateError('Approve the model first; its platform values live on the catalogue model');
    const catalogId = partnerModel?.catalogId ?? id;
    const updated = await this.setupValues.update(catalogId, input ?? {});
    await this.activity.record({
      tenantId: SYSTEM_TENANT_ID, service: 'auth', action: 'system.device_model.platform_values_updated', entityType: 'device_model',
      entityId: catalogId, summary: 'Platform values updated', actorId: staff.id, actorRole: staff.role, actorEmail: staff.email,
      metadata: { values: Object.fromEntries(updated.platformValues.map((v) => [v.key, v.overridden ? v.value : null])) },
    });
    if (!partnerModel) return updated;
    const partner = await this.found(partnerModel.partnerId);
    return { ...toModelView(partnerModel, undefined, updated.platformValues), partner: { id: partner.id, companyName: partner.companyName } };
  }

  /** Approving links the model to the platform catalog, adding the catalog entry if this is its first supplier. */
  async approveModel(token: string, id: string) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    const model = await this.foundModel(id);
    const problem = typedIpProblem(model.pendingRevision?.commands ?? model.commands);
    if (problem) throw new DevicePartnerStateError(problem);
    const missing = missingRequiredPurposes(model.pendingRevision?.commands ?? model.commands);
    if (missing.length) throw new DevicePartnerStateError(missingPurposesMessage(missing));
    const version = model.pendingRevision ?? model;
    const noPassword = passwordProblem(version.commands, !!version.smsPasswordEnc);
    if (noPassword) throw new DevicePartnerStateError(noPassword);
    if (model.pendingRevision) {
      const { submittedAt: _submitted, ...revision } = model.pendingRevision;
      const next: StoredPartnerModel = {
        ...model, ...revision, pendingRevision: null, revisionRejectionReason: null,
        reviewedBy: staff.id, reviewedAt: new Date(), updatedAt: new Date(),
      };
      await this.repo.saveModel(next);
      await this.auditModel(staff, 'approved', next);
      return toModelView(next, undefined, (await this.platformOf([next]))(next.catalogId));
    }
    if (model.status === 'approved') throw new DevicePartnerStateError('This model is already approved');
    let catalog = await this.catalog.findByManufacturerAndModel(model.manufacturer, model.model);
    if (!catalog) {
      const now = new Date();
      catalog = {
        id: randomUUID(), manufacturer: model.manufacturer, model: model.model, deviceType: model.deviceType, protocolType: 'TCP',
        defaultPort: null, supportedFeatures: [...new Set(model.features.map((f) => FEATURE_TO_CATALOG[f]).filter(Boolean))],
        status: 'supported', configurationInstructions: model.setupSequence.join('\n') || null,
        smsCommands: model.commands.map((c) => c.command).filter((c) => !isLocationCommand(c)), wiringNotes: model.wiringNotes, diagramUrls: [],
        createdByUserId: staff.id, createdAt: now, updatedAt: now,
      };
      await this.catalog.save(catalog);
    }
    const next: StoredPartnerModel = {
      ...model, catalogId: catalog.id, status: 'approved', rejectionReason: null, reviewedBy: staff.id, reviewedAt: new Date(), updatedAt: new Date(),
    };
    await this.repo.saveModel(next);
    await this.auditModel(staff, 'approved', next);
    // Stock sent while the model waited goes in with it.
    const waiting = (await this.repo.restocks({ partnerId: next.partnerId, status: 'pending' })).filter((r) => r.partnerModelId === next.id);
    if (waiting.length) await this.importRestocks(waiting, staff.id);
    return toModelView(next, undefined, (await this.platformOf([next]))(next.catalogId));
  }

  async rejectModel(token: string, id: string, reason: unknown) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    const model = await this.foundModel(id);
    const problem = typedIpProblem(model.pendingRevision?.commands ?? model.commands);
    if (problem) throw new DevicePartnerStateError(problem);
    if (model.pendingRevision) {
      // The live version stays approved; only the proposed one is turned down.
      const next: StoredPartnerModel = { ...model, pendingRevision: null, revisionRejectionReason: reasonOf(reason), updatedAt: new Date() };
      await this.repo.saveModel(next);
      await this.auditModel(staff, 'rejected', next);
      return toModelView(next, undefined, (await this.platformOf([next]))(next.catalogId));
    }
    if (model.status === 'rejected') throw new DevicePartnerStateError('This model is already rejected');
    const next: StoredPartnerModel = {
      ...model, status: 'rejected', rejectionReason: reasonOf(reason), reviewedBy: staff.id, reviewedAt: new Date(), updatedAt: new Date(),
    };
    await this.repo.saveModel(next);
    await this.auditModel(staff, 'rejected', next);
    return toModelView(next, undefined, (await this.platformOf([next]))(next.catalogId));
  }

  async restocks(token: string, status?: RestockStatus) {
    await this.staff(token, 'admin.device_partners.read');
    const rows = await this.repo.restocks({ status });
    return { items: rows.map((r) => ({
      id: r.id, partner: { id: r.partnerId, companyName: r.companyName }, partnerModelId: r.partnerModelId, manufacturer: r.manufacturer,
      model: r.model, modelStatus: r.modelStatus, imei: r.imei, status: r.status, rejectionReason: r.rejectionReason,
      createdAt: r.createdAt.toISOString(), reviewedAt: r.reviewedAt?.toISOString() ?? null,
    })) };
  }

  async approveRestocks(token: string, ids: unknown) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    const pending = (await this.repo.restocks({ ids: this.idList(ids), status: 'pending' }));
    if (pending.some((r) => r.modelStatus !== 'approved')) throw new DevicePartnerStateError('Approve the device model before its stock');
    const result = await this.importRestocks(pending, staff.id);
    await this.auditRestock(staff, 'approved', pending.map((r) => r.id));
    return result;
  }

  /**
   * Imports pending units of approved models into fleet as platform stock, then lets waitlisted requests claim them.
   * Runs when a partner uploads stock of an approved model and when a model is approved.
   */
  async importRestocks(pending: Awaited<ReturnType<DevicePartnerRepository['restocks']>>, reviewerId: string) {
    // An IMEI registered since upload belongs to someone else; importing would skip it but still credit the partner.
    const registered = await this.repo.fleetImeis(pending.map((r) => r.imei));
    const taken = pending.filter((r) => registered.has(r.imei)).map((r) => r.id);
    if (taken.length) await this.repo.reviewRestocks(taken, 'rejected', reviewerId, 'IMEI is already registered');
    const byModel = new Map<string, typeof pending>();
    for (const r of pending.filter((p) => !registered.has(p.imei))) byModel.set(r.partnerModelId, [...(byModel.get(r.partnerModelId) ?? []), r]);
    let approved = 0;
    for (const units of byModel.values()) {
      const catalog = await this.catalog.findByManufacturerAndModel(units[0].manufacturer, units[0].model);
      if (!catalog) throw new DevicePartnerStateError('The approved model is missing from the catalog');
      await this.fleet.importUnits(units.map((u) => ({ imei: u.imei, manufacturer: catalog.manufacturer, model: catalog.model })));
      await this.repo.reviewRestocks(units.map((u) => u.id), 'approved', reviewerId, null);
      approved += units.length;
    }
    return { approved, rejected: taken.length };
  }

  async rejectRestocks(token: string, ids: unknown, reason: unknown) {
    const staff = await this.staff(token, 'admin.device_partners.manage');
    const list = this.idList(ids);
    await this.repo.reviewRestocks(list, 'rejected', staff.id, reasonOf(reason));
    await this.auditRestock(staff, 'rejected', list);
    return { rejected: list.length };
  }

  private idList(ids: unknown): string[] {
    if (!Array.isArray(ids) || !ids.length || ids.length > 5000) throw new OnboardingValidationError('ids', 'ids must list 1 to 5000 restock ids');
    return [...new Set(ids.map(String))];
  }

  private staff(token: string, permission: PermissionKey): Promise<Staff> {
    return requireStaff({ tokens: this.tokens, access: this.access, users: this.users }, token, permission);
  }

  private async found(id: string) {
    const partner = await this.repo.partner('id', id).catch(() => null);
    if (!partner) throw new DevicePartnerNotFoundError();
    return partner;
  }

  private async foundModel(id: string) {
    const model = await this.repo.model(id).catch(() => null);
    if (!model || model.status === 'draft') throw new DevicePartnerNotFoundError();
    return model;
  }

  private async setStatus(partner: StoredDevicePartner, status: DevicePartnerStatus) {
    const next = { ...partner, status, updatedAt: new Date() };
    await this.repo.savePartner(next);
    return next;
  }

  private async assertEmailFree(email: string) {
    // A partner is its own identity: the same email may also be an installer, tenant user or platform staff.
    const [partner, user, invite] = await Promise.all([
      this.repo.partner('email', email), this.users.findByEmail(email, 'partner'), this.invites.findByEmail(email, 'partner'),
    ]);
    if (partner || user || invite) throw new EmailTakenError();
  }

  /** Reuses a pending invite under a new token, so only the latest link works. */
  private async sendInvite(partner: StoredDevicePartner, invitedBy: string) {
    const pending = await this.invites.findByEmail(partner.email, 'partner');
    const now = new Date();
    const invite = {
      id: pending?.role === Role.DEVICE_PARTNER ? pending.id : this.ids.generate(),
      email: partner.email, role: Role.DEVICE_PARTNER, tenantId: SYSTEM_TENANT_ID, token: this.ids.generate(), invitedBy,
      status: 'pending' as const, expiresAt: new Date(now.getTime() + INVITE_TTL_MS), createdAt: now,
    };
    await this.invites.save(invite);
    await this.notifier.sendInstallerInviteEmail({ email: invite.email, role: invite.role, inviteToken: invite.token });
  }

  private audit(staff: Staff, action: string, summary: string, partner: StoredDevicePartner) {
    return this.activity.record({
      tenantId: SYSTEM_TENANT_ID, service: 'auth', action, entityType: 'device_partner', entityId: partner.id,
      summary: `${summary}: ${partner.companyName}`, actorId: staff.id, actorRole: staff.role, actorEmail: staff.email,
      metadata: { email: partner.email, status: partner.status },
    });
  }

  private auditModel(staff: Staff, verb: string, model: StoredPartnerModel) {
    return this.activity.record({
      tenantId: SYSTEM_TENANT_ID, service: 'auth', action: `system.device_partner.model_${verb}`, entityType: 'device_partner_model',
      entityId: model.id, summary: `Partner model ${verb}: ${model.manufacturer} ${model.model}`, actorId: staff.id, actorRole: staff.role,
      actorEmail: staff.email, metadata: { partnerId: model.partnerId, reason: model.rejectionReason },
    });
  }

  private auditRestock(staff: Staff, verb: string, ids: string[]) {
    return this.activity.record({
      tenantId: SYSTEM_TENANT_ID, service: 'auth', action: `system.device_partner.restock_${verb}`, entityType: 'device_partner_restock',
      entityId: ids[0] ?? 'none', summary: `${ids.length} partner units ${verb}`, actorId: staff.id, actorRole: staff.role,
      actorEmail: staff.email, metadata: { ids },
    });
  }
}

export type KycReviewFilter = Omit<KycSubmissionFilter, 'subjectType'> & {
  subjectType?: KycSubject | 'owner_operator' | 'enterprise';
  /** One applicant's row, by application id; only applicant rows are listed. */
  subjectId?: string;
};

const emptyKycSummary = (): Record<string, number> => ({
  total: 0, verifying: 0, manual_review: 0, verified: 0, rejected: 0, failed: 0,
});

type FoundKycSubmission = Awaited<ReturnType<DevicePartnerRepository['kycSubmissions']>>['items'][number];

function toKycSubmission({ kyc, name, email, phone, partner, livenessFailure }: FoundKycSubmission) {
  // A failed check on a draft reads like an owner operator's failed ID card: rejected by the system, not yet submitted.
  if (livenessFailure) {
    const at = livenessFailure.at.toISOString();
    return {
      subjectType: kyc.subjectType, subjectId: kyc.subjectId, name, email, phone, partner,
      status: 'rejected' as const, failed: true, submittedAt: at, decidedAt: at, decidedBy: { kind: 'system' as const },
      decisionReason: `Liveness: ${livenessFailure.reason ?? 'the check did not pass.'}`, checks: kyc.checks,
    };
  }
  return {
    subjectType: kyc.subjectType,
    subjectId: kyc.subjectId,
    name,
    email,
    phone,
    partner,
    status: kyc.status,
    failed: isKycFailed(kyc),
    submittedAt: kyc.submittedAt?.toISOString() ?? null,
    decidedAt: kyc.decidedAt?.toISOString() ?? null,
    decidedBy: kyc.decidedBy,
    decisionReason: kyc.decisionReason,
    checks: kyc.checks,
  };
}
