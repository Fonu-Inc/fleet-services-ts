import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { UniqueConstraintViolationException } from '@mikro-orm/core';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type {
  DevicePartnerStatus,
  PartnerModelStatus,
  RestockStatus,
  StoredDevicePartner,
  StoredPartnerModel,
  StoredRestock,
} from '../domain/device-partner';
import { DevicePartnerStateError, withPurposes } from '../domain/device-partner';
import type { WaitingDeviceRequest } from '../domain/device-request-notice';
import { ORGANISATION_NAME } from '../../../mikro-device-setup-request.repository';
import type { KycDocument, KycStatus, KycSubject, KycVerdict, StoredKyc } from '../domain/kyc';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { freePlatformStockSql } from '@auth/device-stock/infrastructure/persistence/free-platform-stock.sql';

export const PARTNER_UNIT_STATES = ['pending', 'available', 'held', 'deployed', 'unavailable', 'rejected'] as const;
export type PartnerUnitState = (typeof PARTNER_UNIT_STATES)[number];
export const PARTNER_DEVICE_STATUSES = ['active', 'inactive', 'suspended', 'failed'] as const;
export type PartnerDeviceStatus = (typeof PARTNER_DEVICE_STATUSES)[number];

type Row = Record<string, any>;
const json = (v: unknown) => JSON.stringify(v ?? null);
const date = (v: unknown) => (v ? new Date(v as string) : null);

const toPartner = (r: Row): StoredDevicePartner => ({
  id: r.id, userId: r.user_id, companyName: r.company_name, contactName: r.contact_name, email: r.email,
  phoneNumber: r.phone_number, status: r.status, profile: r.profile ?? {}, branding: r.branding ?? null,
  invitedBy: r.invited_by, createdAt: new Date(r.created_at), updatedAt: new Date(r.updated_at),
});

const toModel = (r: Row): StoredPartnerModel => ({
  id: r.id, partnerId: r.partner_id, catalogId: r.catalog_id, brand: r.brand, manufacturer: r.manufacturer, model: r.model,
  deviceType: r.device_type, features: r.features ?? [], photoKeys: r.photo_keys ?? [], wiringNotes: r.wiring_notes,
  commands: withPurposes(r.commands), setupSequence: r.setup_sequence ?? [], sampleImei: r.sample_imei ?? null, version: r.version ?? 1, smsPasswordEnc: r.sms_password_enc ?? null,
  pendingRevision: r.pending_revision ? { ...r.pending_revision, commands: withPurposes(r.pending_revision.commands) } : null, revisionRejectionReason: r.revision_rejection_reason ?? null,
  status: r.status, rejectionReason: r.rejection_reason,
  reviewedBy: r.reviewed_by, reviewedAt: date(r.reviewed_at), createdAt: new Date(r.created_at), updatedAt: new Date(r.updated_at),
});

const toRestock = (r: Row): StoredRestock => ({
  id: r.id, partnerId: r.partner_id, partnerModelId: r.partner_model_id, imei: r.imei,
  status: r.status, rejectionReason: r.rejection_reason, reviewedBy: r.reviewed_by, reviewedAt: date(r.reviewed_at),
  createdAt: new Date(r.created_at),
});

const toKyc = (r: Row): StoredKyc => ({
  subjectType: r.subject_type, subjectId: r.subject_id, status: r.status, fields: r.fields ?? {}, documents: r.documents ?? {},
  submittedAt: date(r.submitted_at), verifiedAt: date(r.verified_at), decisionReason: r.decision_reason,
  checks: r.checks ?? [], decidedBy: r.decided_by ?? null, decidedAt: date(r.decided_at),
  updatedAt: new Date(r.updated_at),
});

export type DevicePartnerListFilter = {
  search?: string; status?: DevicePartnerStatus; kycStatus?: KycStatus; createdFrom?: Date; createdTo?: Date;
};

export type KycSubmissionFilter = { subjectType?: KycSubject; statuses?: (KycStatus | 'failed')[]; q?: string; from?: Date; to?: Date };

// How the admin KYC review reads a row; `lf` is the failed liveness check of a draft.
const SUBMITTED = 'coalesce(k.submitted_at, lf.at)';
const REVIEW_STATUS = `(case when lf.at is not null then 'rejected' else k.status end)`;
const REVIEW_FAILED = `(lf.at is not null or (k.status = 'rejected' and coalesce(k.decided_by->>'kind', '') = 'system'))`;

export const like = (q: string) => `%${q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export type ModelAwaitingAlert = { id: string; manufacturer: string; model: string; companyName: string; newVersion: number | null };

@Injectable()
export class DevicePartnerRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  /** Partners live only in Postgres; the in-memory backend has none. */
  get enabled(): boolean {
    return this.config.persistence.backend === 'mikro-orm';
  }

  async sql<T = Row>(query: string, params: unknown[] = []): Promise<T[]> {
    if (!this.enabled) throw new ServiceUnavailableException('Device partners need the database');
    return (await getAuthOrm(this.config.db)).em.fork().getConnection().execute<T[]>(query, params);
  }

  async activePartners(): Promise<StoredDevicePartner[]> {
    return (await this.sql(`select * from device_partners where status = 'active' and user_id is not null order by created_at`)).map(toPartner);
  }

  /** The email is kept on update unless updateEmail is set: it is the partner's identity once invited. */
  async savePartner(p: StoredDevicePartner, updateEmail = false): Promise<void> {
    await this.sql(`insert into device_partners (id,user_id,company_name,contact_name,email,phone_number,status,profile,branding,invited_by,created_at,updated_at)
      values (?,?,?,?,?,?,?,?::jsonb,?::jsonb,?,?,?)
      on conflict (id) do update set user_id=excluded.user_id, company_name=excluded.company_name, contact_name=excluded.contact_name,
        ${updateEmail ? 'email=excluded.email,' : ''}
        phone_number=excluded.phone_number, status=excluded.status, profile=excluded.profile, branding=excluded.branding, updated_at=excluded.updated_at`,
    [p.id, p.userId, p.companyName, p.contactName, p.email, p.phoneNumber, p.status, json(p.profile), p.branding ? json(p.branding) : null,
      p.invitedBy, p.createdAt, p.updatedAt]);
  }

  async partner(where: 'id' | 'email' | 'user_id', value: string): Promise<StoredDevicePartner | null> {
    if (!this.enabled) return null;
    const [row] = await this.sql(`select * from device_partners where ${where} = ?`, [value]);
    return row ? toPartner(row) : null;
  }

  async listPartners(filters: DevicePartnerListFilter, page: { page: number; limit: number }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters.status) { where.push('status = ?'); params.push(filters.status); }
    if (filters.search?.trim()) {
      where.push('(company_name ilike ? or contact_name ilike ? or email ilike ?)');
      params.push(like(filters.search), like(filters.search), like(filters.search));
    }
    if (filters.kycStatus) {
      where.push(`coalesce((select k.status from kyc_records k where k.subject_type = 'partner' and k.subject_id = device_partners.id::text), 'not_started') = ?`);
      params.push(filters.kycStatus);
    }
    if (filters.createdFrom) { where.push('created_at >= ?'); params.push(filters.createdFrom); }
    if (filters.createdTo) { where.push('created_at <= ?'); params.push(filters.createdTo); }
    const clause = where.length ? `where ${where.join(' and ')}` : '';
    const [rows, [{ total }], counts] = await Promise.all([
      this.sql(`select * from device_partners ${clause} order by created_at desc, id limit ? offset ?`,
        [...params, page.limit, (page.page - 1) * page.limit]),
      this.sql<{ total: number }>(`select count(*)::int total from device_partners ${clause}`, params),
      this.sql<{ status: string; count: number }>('select status, count(*)::int count from device_partners group by status'),
    ]);
    return { items: rows.map(toPartner), total, counts: Object.fromEntries(counts.map((c) => [c.status, c.count])) as Record<string, number> };
  }

  /** Another submitted, not rejected KYC of the same kind already holds this ID number. */
  async kycIdNumberInUse(subjectType: KycSubject, subjectId: string, idNumber: string): Promise<boolean> {
    const rows = await this.sql(
      `select 1 from kyc_records where subject_type = ? and subject_id <> ? and fields->>'idNumber' = ?
        and status in ('verifying', 'verified', 'manual_review') limit 1`,
      [subjectType, subjectId, idNumber],
    );
    return rows.length > 0;
  }

  async kyc(subjectType: KycSubject, subjectId: string): Promise<StoredKyc> {
    const [row] = await this.sql('select * from kyc_records where subject_type = ? and subject_id = ?', [subjectType, subjectId]);
    return row ? toKyc(row) : {
      subjectType, subjectId, status: 'not_started', fields: {}, documents: {}, submittedAt: null, verifiedAt: null,
      decisionReason: null, checks: [], decidedBy: null, decidedAt: null, updatedAt: new Date(),
    };
  }

  /**
   * Submitted KYC of partners and installers, newest first. 'failed' is a rejection by the registry checks.
   * A draft whose liveness check failed cannot be submitted, so it is listed too, as a failed rejection
   * dated by that check, until a later check passes.
   */
  async kycSubmissions(filter: KycSubmissionFilter, page: { page: number; limit: number }) {
    const where = [`(k.status not in ('not_started', 'in_progress') or lf.at is not null)`];
    const params: unknown[] = [];
    if (filter.subjectType) {
      where.push('k.subject_type = ?');
      params.push(filter.subjectType);
    }
    if (filter.q?.trim()) {
      where.push(`(coalesce(p.company_name, '') ilike ? or coalesce(p.email, i.email, '') ilike ?
        or trim(coalesce(i.first_name, '') || ' ' || coalesce(i.last_name, '')) ilike ? or coalesce(ip.company_name, '') ilike ?)`);
      params.push(...Array(4).fill(like(filter.q)));
    }
    if (filter.from) {
      where.push(`${SUBMITTED} >= ?`);
      params.push(filter.from);
    }
    if (filter.to) {
      where.push(`${SUBMITTED} <= ?`);
      params.push(filter.to);
    }
    const from = `from kyc_records k
      left join device_partners p on k.subject_type = 'partner' and p.id::text = k.subject_id
      left join installers i on k.subject_type = 'installer' and i.id::text = k.subject_id
      left join device_partners ip on ip.id = i.partner_id
      left join lateral (
        select s.reason, s.updated_at as at from kyc_liveness_sessions s
        where k.status = 'in_progress' and s.subject_type = k.subject_type and s.subject_id = k.subject_id and s.status = 'failed'
          and not exists (select 1 from kyc_liveness_sessions ok
            where ok.subject_type = s.subject_type and ok.subject_id = s.subject_id and ok.status in ('passed', 'review'))
        order by s.created_at desc limit 1
      ) lf on true
      where ${where.join(' and ')}`;
    const statuses = filter.statuses ?? [];
    const plain = statuses.filter((s) => s !== 'failed');
    const anyOf = [
      ...(statuses.includes('failed') ? [REVIEW_FAILED] : []),
      ...(plain.length ? [`${REVIEW_STATUS} in (select jsonb_array_elements_text(?::jsonb))`] : []),
    ];
    const statusWhere = anyOf.length ? ` and (${anyOf.join(' or ')})` : '';
    const statusParams = plain.length ? [json(plain)] : [];
    const [rows, counts] = await Promise.all([
      this.sql(`select k.*, p.company_name as partner_company, p.email as partner_email,
          trim(coalesce(i.first_name, '') || ' ' || coalesce(i.last_name, '')) as installer_name, i.email as installer_email,
          coalesce(p.phone_number, i.phone_number) as phone,
          ip.id::text as installer_partner_id, ip.company_name as installer_company, lf.reason as liveness_reason, lf.at as liveness_failed_at, count(*) over () as total
        ${from}${statusWhere} order by ${SUBMITTED} desc nulls last, k.updated_at desc limit ? offset ?`,
      [...params, ...statusParams, page.limit, (page.page - 1) * page.limit]),
      this.sql<{ status: string; failed: boolean; count: string }>(`select ${REVIEW_STATUS} as status,
          ${REVIEW_FAILED} as failed, count(*) as count
        ${from} group by 1, 2`, params),
    ]);
    const summary: Record<string, number> = { total: 0, verifying: 0, manual_review: 0, verified: 0, rejected: 0, failed: 0 };
    for (const c of counts) {
      summary.total += Number(c.count);
      summary[c.status] = (summary[c.status] ?? 0) + Number(c.count);
      if (c.failed) summary.failed += Number(c.count);
    }
    return {
      summary,
      total: rows.length ? Number(rows[0].total) : 0,
      items: rows.map((r) => ({
        kyc: toKyc(r),
        livenessFailure: r.liveness_failed_at ? { reason: r.liveness_reason as string | null, at: new Date(r.liveness_failed_at) } : null,
        name: r.subject_type === 'partner' ? (r.partner_company ?? '') : (r.installer_name ?? ''),
        email: (r.subject_type === 'partner' ? r.partner_email : r.installer_email) ?? null,
        phone: (r.phone as string | null) ?? null,
        partner: r.subject_type === 'partner'
          ? { id: r.subject_id as string, companyName: (r.partner_company ?? '') as string }
          : r.installer_partner_id ? { id: r.installer_partner_id as string, companyName: (r.installer_company ?? '') as string } : null,
      })),
    };
  }

  async kycStatuses(subjectType: KycSubject, subjectIds: string[]): Promise<Map<string, KycStatus>> {
    if (!subjectIds.length) return new Map();
    const rows = await this.sql<{ subject_id: string; status: KycStatus }>(
      'select subject_id, status from kyc_records where subject_type = ? and subject_id in (select jsonb_array_elements_text(?::jsonb))',
      [subjectType, json(subjectIds)]);
    return new Map(rows.map((r) => [r.subject_id, r.status]));
  }

  /** The partner-set days and slots of each installer who passed KYC; the rest are left out. */
  async verifiedInstallerSchedules(installerIds: string[]): Promise<Map<string, { workingDays: string[]; timeSlots: string[] }>> {
    const rows = await this.sql<{ subject_id: string; working_days: string[] | null; time_slots: string[] | null }>(
      `select subject_id, fields->'workingDays' as working_days, fields->'timeSlots' as time_slots from kyc_records
        where subject_type = 'installer' and status = 'verified' and subject_id in (select jsonb_array_elements_text(?::jsonb))`,
      [json(installerIds)]);
    return new Map(rows.map((r) => [r.subject_id, { workingDays: r.working_days ?? [], timeSlots: r.time_slots ?? [] }]));
  }

  /** Merges the schedule alone, so a KYC verdict or an installer's save landing meanwhile is kept. */
  async saveInstallerSchedule(installerId: string, schedule: { workingDays?: string[]; timeSlots?: string[] }): Promise<void> {
    await this.sql(`insert into kyc_records (subject_type, subject_id, status, fields, documents, updated_at)
      values ('installer', ?, 'in_progress', ?::jsonb, '{}'::jsonb, now())
      on conflict (subject_type, subject_id) do update set fields = kyc_records.fields || excluded.fields, updated_at = excluded.updated_at`,
    [installerId, json(schedule)]);
  }

  async saveKyc(k: StoredKyc): Promise<void> {
    await this.sql(`insert into kyc_records (subject_type,subject_id,status,fields,documents,submitted_at,verified_at,decision_reason,
        checks,decided_by,decided_at,updated_at)
      values (?,?,?,?::jsonb,?::jsonb,?,?,?,?::jsonb,?::jsonb,?,?)
      on conflict (subject_type,subject_id) do update set status=excluded.status, fields=excluded.fields,
        submitted_at=excluded.submitted_at, verified_at=excluded.verified_at, decision_reason=excluded.decision_reason,
        checks=excluded.checks, decided_by=excluded.decided_by, decided_at=excluded.decided_at, updated_at=excluded.updated_at`,
    [k.subjectType, k.subjectId, k.status, json(k.fields), json(k.documents), k.submittedAt, k.verifiedAt, k.decisionReason,
      json(k.checks ?? []), k.decidedBy ? json(k.decidedBy) : null, k.decidedAt ?? null, k.updatedAt]);
  }

  /** Fields only, never the status: a save after submission must not undo a verdict that landed since it read. */
  async saveKycFields(subjectType: KycSubject, subjectId: string, fields: Record<string, unknown>, updatedAt: Date): Promise<void> {
    await this.sql('update kyc_records set fields = ?::jsonb, updated_at = ? where subject_type = ? and subject_id = ?',
      [json(fields), updatedAt, subjectType, subjectId]);
  }

  /** Records waiting on a verdict since before `before`, oldest first: the KYC sweep's work list. */
  async kycAwaitingVerification(before: Date, limit: number): Promise<StoredKyc[]> {
    const rows = await this.sql(
      "select * from kyc_records where status = 'verifying' and updated_at <= ? order by updated_at limit ?",
      [before, limit],
    );
    return rows.map(toKyc);
  }

  /**
   * Applies the engine's verdict only while the record still waits for one and is unchanged since `readAt`,
   * so an admin's decision is never overwritten and an answer is never written over an edit it did not see.
   * Writes the checks and the decider as an inline verdict does: the system decides a pass or a rejection,
   * and a review is left undecided for a person. Compared to the millisecond: an upload writes now() in
   * microseconds, and the Date the caller read holds milliseconds.
   */
  async settleKyc(subjectType: KycSubject, subjectId: string, verdict: KycVerdict, now: Date, readAt: Date): Promise<boolean> {
    const decided = verdict.status === 'verified' || verdict.status === 'rejected';
    const rows = await this.sql(
      `update kyc_records set status = ?, decision_reason = ?, checks = ?::jsonb, decided_by = ?::jsonb, decided_at = ?,
         verified_at = ?, updated_at = ?
       where subject_type = ? and subject_id = ? and status = 'verifying'
         and date_trunc('milliseconds', updated_at) = ?
       returning subject_id`,
      [verdict.status, verdict.reason, json(verdict.checks ?? []), decided ? json({ kind: 'system' }) : null, decided ? now : null,
        verdict.status === 'verified' ? now : null, now, subjectType, subjectId, readAt],
    );
    return rows.length === 1;
  }

  /**
   * Documents change only here, merged in one statement: uploads run for seconds while the file is stored,
   * so a whole-record write (saveKyc) from a parallel upload or field save would drop them.
   */
  async saveKycDocument(subjectType: KycSubject, subjectId: string, type: string, doc: KycDocument): Promise<void> {
    await this.sql(`insert into kyc_records (subject_type,subject_id,status,fields,documents,updated_at)
      values (?,?,'in_progress','{}'::jsonb,jsonb_build_object(?::text, ?::jsonb),now())
      on conflict (subject_type,subject_id) do update set documents=coalesce(kyc_records.documents,'{}'::jsonb) || excluded.documents,
        status=case when kyc_records.status='not_started' then 'in_progress' else kyc_records.status end, updated_at=now()`,
    [subjectType, subjectId, type, json(doc)]);
  }

  async saveModel(m: StoredPartnerModel): Promise<void> {
    await this.sql(`insert into device_partner_models (id,partner_id,catalog_id,brand,manufacturer,model,device_type,features,photo_keys,wiring_notes,
        commands,setup_sequence,sample_imei,version,sms_password_enc,pending_revision,revision_rejection_reason,status,rejection_reason,reviewed_by,reviewed_at,created_at,updated_at)
      values (?,?,?,?,?,?,?,?::jsonb,?::jsonb,?,?::jsonb,?::jsonb,?,?,?,?::jsonb,?,?,?,?,?,?,?)
      on conflict (id) do update set catalog_id=excluded.catalog_id, brand=excluded.brand, manufacturer=excluded.manufacturer, model=excluded.model,
        device_type=excluded.device_type, features=excluded.features, photo_keys=excluded.photo_keys, wiring_notes=excluded.wiring_notes,
        commands=excluded.commands, setup_sequence=excluded.setup_sequence, sample_imei=excluded.sample_imei, version=excluded.version, sms_password_enc=excluded.sms_password_enc,
        pending_revision=excluded.pending_revision, revision_rejection_reason=excluded.revision_rejection_reason,
        status=excluded.status, rejection_reason=excluded.rejection_reason,
        reviewed_by=excluded.reviewed_by, reviewed_at=excluded.reviewed_at, updated_at=excluded.updated_at`,
    [m.id, m.partnerId, m.catalogId, m.brand, m.manufacturer, m.model, m.deviceType, json(m.features), json(m.photoKeys), m.wiringNotes,
      json(m.commands), json(m.setupSequence), m.sampleImei ?? null, m.version, m.smsPasswordEnc, m.pendingRevision ? json(m.pendingRevision) : null,
      m.revisionRejectionReason, m.status, m.rejectionReason, m.reviewedBy, m.reviewedAt, m.createdAt, m.updatedAt]);
  }

  async model(id: string): Promise<StoredPartnerModel | null> {
    const [row] = await this.sql('select * from device_partner_models where id = ?', [id]);
    return row ? toModel(row) : null;
  }

  async modelByPair(partnerId: string, manufacturer: string, model: string): Promise<StoredPartnerModel | null> {
    const [row] = await this.sql(`select * from device_partner_models where partner_id = ?
      and lower(manufacturer) = lower(?) and lower(model) = lower(?)`, [partnerId, manufacturer, model]);
    return row ? toModel(row) : null;
  }

  async models(filters: { partnerId?: string; status?: PartnerModelStatus }): Promise<(StoredPartnerModel & { companyName: string })[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters.partnerId) { where.push('m.partner_id = ?'); params.push(filters.partnerId); }
    // A revision of an approved model waits for review like a new model does.
    if (filters.status === 'waiting') where.push(`(m.status = 'waiting' or m.pending_revision is not null)`);
    else if (filters.status) { where.push('m.status = ?'); params.push(filters.status); }
    const rows = await this.sql(`select m.*, p.company_name from device_partner_models m join device_partners p on p.id = m.partner_id
      ${where.length ? `where ${where.join(' and ')}` : ''} order by m.created_at desc, m.id`, params);
    return rows.map((r) => ({ ...toModel(r), companyName: r.company_name }));
  }

  /**
   * Marks every waiting model staff have not been told about (or that changed since) as alerted, and returns them,
   * unless an alert went out in the last `holdMinutes`: then they wait for the next one.
   */
  async claimModelsForApprovalAlert(holdMinutes: number): Promise<ModelAwaitingAlert[]> {
    const rows = await this.sql(`update device_partner_models m set approval_alert_at = greatest(now(), m.updated_at) from device_partners p
      where p.id = m.partner_id and (m.status = 'waiting' or m.pending_revision is not null)
        and (m.approval_alert_at is null or m.approval_alert_at < m.updated_at)
        and not exists (select 1 from device_partner_models r where r.approval_alert_at > now() - make_interval(mins => ?))
      returning m.id, m.manufacturer, m.model, p.company_name, (m.pending_revision->>'version')::int new_version`, [holdMinutes]);
    return rows.map((r) => ({ id: r.id as string, manufacturer: r.manufacturer as string, model: r.model as string,
      companyName: r.company_name as string, newVersion: (r.new_version as number | null) ?? null }));
  }

  async insertRestocks(rows: StoredRestock[]): Promise<void> {
    if (!rows.length) return;
    await this.sql(`insert into device_partner_restocks (id,partner_id,partner_model_id,imei,status,created_at)
      select x.id::uuid, x.partner_id::uuid, x.partner_model_id::uuid, x.imei, 'pending', now()
      from jsonb_to_recordset(?::jsonb) x(id text, partner_id text, partner_model_id text, imei text)`,
    [json(rows.map((r) => ({ id: r.id, partner_id: r.partnerId, partner_model_id: r.partnerModelId, imei: r.imei })))])
      .catch((error: unknown) => {
        // Two uploads of one IMEI at once: the second loses on the unique index.
        if (error instanceof UniqueConstraintViolationException || (error as { code?: string })?.code === '23505') {
          throw new DevicePartnerStateError('One of these IMEIs was registered a moment ago. Upload again to see which.');
        }
        throw error;
      });
  }

  async restocks(filters: { partnerId?: string; status?: RestockStatus; ids?: string[] }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters.partnerId) { where.push('r.partner_id = ?'); params.push(filters.partnerId); }
    if (filters.status) { where.push('r.status = ?'); params.push(filters.status); }
    if (filters.ids) { where.push('r.id::text in (select jsonb_array_elements_text(?::jsonb))'); params.push(json(filters.ids)); }
    const rows = await this.sql(`select r.*, m.manufacturer, m.model, m.status model_status, p.company_name
      from device_partner_restocks r join device_partner_models m on m.id = r.partner_model_id join device_partners p on p.id = r.partner_id
      ${where.length ? `where ${where.join(' and ')}` : ''} order by r.created_at desc, r.id limit 5000`, params);
    return rows.map((r) => ({ ...toRestock(r), manufacturer: r.manufacturer as string, model: r.model as string,
      modelStatus: r.model_status as PartnerModelStatus, companyName: r.company_name as string }));
  }

  async existingImeis(imeis: string[]): Promise<Set<string>> {
    if (!imeis.length) return new Set();
    await this.assertFleet();
    const rows = await this.sql<{ imei: string }>(`select imei from device_partner_restocks where status <> 'rejected'
      and imei in (select jsonb_array_elements_text(?::jsonb))
      union select imei from fleet_devices where imei in (select jsonb_array_elements_text(?::jsonb))`, [json(imeis), json(imeis)]);
    return new Set(rows.map((r) => r.imei));
  }

  async fleetImeis(imeis: string[]): Promise<Set<string>> {
    if (!imeis.length) return new Set();
    await this.assertFleet();
    const rows = await this.sql<{ imei: string }>('select imei from fleet_devices where imei in (select jsonb_array_elements_text(?::jsonb))', [json(imeis)]);
    return new Set(rows.map((r) => r.imei));
  }

  /** A partner unit's state, from its restock row and, once approved, its fleet device. */
  private unitsSql(all = false): string {
    return `select r.id, r.imei, r.rejection_reason, r.fault_reason, r.created_at, r.reviewed_at, m.id model_id, m.manufacturer, m.model,
      m.brand unit_brand, m.device_type unit_device_type,
      case when r.status <> 'approved' then r.status
        when d.id is null then 'unavailable'
        when d.tenant_id <> ? or d.vehicle_id is not null then 'deployed'
        when ${freePlatformStockSql('d')} then 'available'
        when d.hold_cause is not null then 'held'
        else 'unavailable' end state
      from device_partner_restocks r join device_partner_models m on m.id = r.partner_model_id
      left join fleet_devices d on d.imei = r.imei
      ${all ? '' : 'where r.partner_id = ?'}`;
  }

  private async assertFleet(): Promise<void> {
    const [fleet] = await this.sql<{ present: boolean }>("select to_regclass('fleet_devices') is not null present");
    if (!fleet?.present) throw new ServiceUnavailableException('Device inventory is not available');
  }

  /** Customer device requests still waiting for review, made since `since`. */
  async waitingDeviceRequests(since: Date): Promise<WaitingDeviceRequest[]> {
    const [table] = await this.sql<{ present: boolean }>("select to_regclass('fleet_device_setup_requests') is not null present");
    if (!table?.present) return [];
    const rows = await this.sql(`select r.id, r.reference_number, ${ORGANISATION_NAME} organisation_name, r.requesting_email, r.quantity,
        r.manufacturer, r.model, (select p.name from pickup_locations p where p.id = r.pickup_location_id) pickup_location_name,
        (select s.model_id from device_setup_stock_reviews s where s.request_id = r.id) stock_model_id, r.created_at
      from fleet_device_setup_requests r where r.status = 'under_review' and r.created_at > ? order by r.created_at desc limit 200`, [since]);
    return rows.map((r) => ({
      id: r.id as string, referenceNumber: r.reference_number as string,
      requester: (r.organisation_name ?? r.requesting_email ?? 'a customer') as string, quantity: Number(r.quantity ?? 1),
      manufacturer: (r.manufacturer as string | null) ?? null, model: (r.model as string | null) ?? null,
      pickupLocationName: (r.pickup_location_name as string | null) ?? null, stockModelId: (r.stock_model_id as string | null) ?? null,
      createdAt: new Date(r.created_at as string),
    }));
  }

  /** Every partner's approved models with at least one unit free to hold. */
  async stockedModels() {
    const [fleet] = await this.sql<{ present: boolean }>("select to_regclass('fleet_devices') is not null present");
    if (!fleet?.present) return [];
    const rows = await this.sql(`select m.id, m.partner_id, m.catalog_id, m.manufacturer, m.model from device_partner_models m
      where m.status = 'approved' and exists(select 1 from (${this.unitsSql(true)}) u where u.model_id = m.id and u.state = 'available')`,
    [SYSTEM_TENANT_ID, SYSTEM_TENANT_ID]);
    return rows.map((r) => ({
      id: r.id as string, partnerId: r.partner_id as string, catalogId: (r.catalog_id as string | null) ?? null,
      manufacturer: r.manufacturer as string, model: r.model as string,
    }));
  }

  /** What a request asks for, to route it: its model names and the catalog model it was reviewed against. */
  async requestModels(ids: string[]) {
    if (!ids.length) return [];
    const [table] = await this.sql<{ present: boolean }>("select to_regclass('fleet_device_setup_requests') is not null present");
    if (!table?.present) return [];
    const rows = await this.sql(`select r.id, r.manufacturer, r.model, r.status,
        (select s.model_id from device_setup_stock_reviews s where s.request_id = r.id) stock_model_id
      from fleet_device_setup_requests r where r.id::text in (select jsonb_array_elements_text(?::jsonb))`, [json(ids)]);
    return rows.map((r) => ({
      id: r.id as string, status: r.status as string, manufacturer: (r.manufacturer as string | null) ?? null,
      model: (r.model as string | null) ?? null, stockModelId: (r.stock_model_id as string | null) ?? null,
    }));
  }

  /** Requests still waiting for a partner, and those holding or paid for this partner's units. */
  async partnerDeviceRequests(partnerId: string) {
    const [table] = await this.sql<{ present: boolean }>("select to_regclass('fleet_device_setup_requests') is not null present");
    if (!table?.present) return [];
    const rows = await this.sql(`select r.id, r.reference_number, ${ORGANISATION_NAME} organisation_name, r.requesting_email, r.quantity,
        r.manufacturer, r.model, r.state, r.city, r.status, r.created_at, r.decision_reason,
        (select p.name from pickup_locations p where p.id = r.pickup_location_id) pickup_location_name,
        (select s.model_id from device_setup_stock_reviews s where s.request_id = r.id) stock_model_id,
        coalesce((select s.wait_for_remainder from device_setup_stock_reviews s where s.request_id = r.id), false) wait_for_remainder,
        (select a.applicant_type from onboarding_applications a where a.tenant_id = r.tenant_id order by a.created_at desc limit 1) tenant_type,
        coalesce((select jsonb_agg(d.imei order by d.imei) from device_stock_offers o
          join device_stock_offer_units u on u.offer_id = o.id and u.state <> 'released'
          join fleet_devices d on d.id::text = u.device_id::text
          join device_partner_restocks pr on pr.imei = d.imei and pr.partner_id = ? and pr.status = 'approved'
          where o.request_id = r.id), '[]'::jsonb) held_imeis
      from fleet_device_setup_requests r
      where r.status = 'under_review' or exists(select 1 from device_stock_offers o
        join device_stock_offer_units u on u.offer_id = o.id and u.state <> 'released'
        join fleet_devices d on d.id::text = u.device_id::text
        join device_partner_restocks pr on pr.imei = d.imei and pr.partner_id = ? and pr.status = 'approved'
        where o.request_id = r.id)
      order by r.created_at desc limit 200`, [partnerId, partnerId]);
    return rows.map((r) => ({
      id: r.id as string, referenceNumber: r.reference_number as string,
      organisation: (r.organisation_name as string | null) ?? null, requestingEmail: (r.requesting_email as string | null) ?? null,
      requester: (r.organisation_name ?? r.requesting_email ?? 'a customer') as string,
      tenantType: (r.tenant_type as string | null) ?? null, quantity: Number(r.quantity ?? 1),
      manufacturer: (r.manufacturer as string | null) ?? null, model: (r.model as string | null) ?? null,
      state: (r.state as string | null) ?? null, city: (r.city as string | null) ?? null,
      pickupLocationName: (r.pickup_location_name as string | null) ?? null, stockModelId: (r.stock_model_id as string | null) ?? null,
      waitForRemainder: !!r.wait_for_remainder, status: r.status as string, decisionNote: (r.decision_reason as string | null) ?? null,
      heldImeis: (r.held_imeis ?? []) as string[], createdAt: new Date(r.created_at as string),
    }));
  }

  /** The partner's approved units with these IMEIs or, with none given, every available one. */
  async ownUnits(partnerId: string, imeis?: string[]) {
    await this.assertFleet();
    const filter = imeis ? 'where imei in (select jsonb_array_elements_text(?::jsonb))' : "where state = 'available'";
    const rows = await this.sql(`select imei, model_id, state from (${this.unitsSql()}) u ${filter} order by created_at, imei`,
      [SYSTEM_TENANT_ID, SYSTEM_TENANT_ID, partnerId, ...(imeis ? [json(imeis)] : [])]);
    return rows.map((r) => ({ imei: r.imei as string, modelId: r.model_id as string, state: r.state as string }));
  }

  async stockByModel(partnerId: string) {
    await this.assertFleet();
    return this.sql<Record<'model_id', string> & Record<PartnerUnitState, number>>(`
      select model_id, count(*) filter (where state = 'pending')::int pending, count(*) filter (where state = 'available')::int available,
        count(*) filter (where state = 'held')::int held, count(*) filter (where state = 'deployed')::int deployed,
        count(*) filter (where state = 'unavailable')::int unavailable, count(*) filter (where state = 'rejected')::int rejected
      from (${this.unitsSql()}) u group by model_id`, [SYSTEM_TENANT_ID, SYSTEM_TENANT_ID, partnerId]);
  }

  async units(
    partnerId: string, filters: { state?: PartnerUnitState; modelId?: string; deviceType?: string; search?: string }, page: { page: number; limit: number },
  ) {
    await this.assertFleet();
    const where: string[] = [];
    const params: unknown[] = [SYSTEM_TENANT_ID, SYSTEM_TENANT_ID, partnerId];
    if (filters.state) { where.push('state = ?'); params.push(filters.state); }
    if (filters.modelId) { where.push('model_id = ?'); params.push(filters.modelId); }
    if (filters.deviceType?.trim()) { where.push('unit_device_type ilike ?'); params.push(filters.deviceType.trim()); }
    if (filters.search?.trim()) {
      where.push("(imei ilike ? or unit_brand ilike ? or manufacturer ilike ? or model ilike ? or (manufacturer || ' ' || model) ilike ?)");
      params.push(...Array(5).fill(like(filters.search)));
    }
    const clause = where.length ? `where ${where.join(' and ')}` : '';
    const [rows, [{ total }]] = await Promise.all([
      this.sql(`select * from (${this.unitsSql()}) u ${clause} order by created_at desc, id limit ? offset ?`,
        [...params, page.limit, (page.page - 1) * page.limit]),
      this.sql<{ total: number }>(`select count(*)::int total from (${this.unitsSql()}) u ${clause}`, params),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id as string, imei: r.imei as string, state: r.state as PartnerUnitState,
        model: { id: r.model_id as string, manufacturer: r.manufacturer as string, model: r.model as string },
        brand: r.unit_brand as string, deviceType: r.unit_device_type as string,
        rejectionReason: r.rejection_reason as string | null, faultReason: (r.fault_reason as string | null) ?? null,
        createdAt: new Date(r.created_at).toISOString(),
        reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
      })),
      total,
    };
  }

  async hasRestock(partnerId: string): Promise<boolean> {
    const [row] = await this.sql<{ present: boolean }>('select exists(select 1 from device_partner_restocks where partner_id = ?) present', [partnerId]);
    return !!row?.present;
  }

  async restockCount(modelId: string): Promise<number> {
    const [row] = await this.sql<{ n: number }>('select count(*)::int n from device_partner_restocks where partner_model_id = ?', [modelId]);
    return row?.n ?? 0;
  }

  async markFaulty(partnerId: string, imei: string, reason: string): Promise<void> {
    await this.sql(`update device_partner_restocks set fault_reason = ?, faulted_at = now()
      where partner_id = ? and imei = ? and status = 'approved'`, [reason, partnerId, imei]);
  }

  async deleteModel(id: string): Promise<void> {
    await this.sql('delete from device_partner_models where id = ?', [id]);
  }

  /** One of the partner's approved units with its fleet device, if fleet has it. */
  async ownUnit(partnerId: string, imei: string) {
    await this.assertFleet();
    const [row] = await this.sql(`select u.*, d.id device_id, d.tenant_id, d.lifecycle_status from (${this.unitsSql()}) u
      left join fleet_devices d on d.imei = u.imei where u.imei = ?`, [SYSTEM_TENANT_ID, SYSTEM_TENANT_ID, partnerId, imei]);
    return row ? {
      imei: row.imei as string, state: row.state as PartnerUnitState, deviceId: (row.device_id as string | null) ?? null,
      tenantId: (row.tenant_id as string | null) ?? null, lifecycleStatus: (row.lifecycle_status as string | null) ?? null,
    } : null;
  }

  /**
   * The partner's units with customers: moved to a customer tenant or onto a vehicle, plus units a customer paid for
   * whose automatic move to that customer failed. `onlineSeconds` is the heartbeat window for active.
   */
  async assignedUnits(
    partnerId: string,
    filters: { modelId?: string; search?: string; status?: PartnerDeviceStatus; tenantId?: string; seenWithinDays?: number },
    page: { page: number; limit: number },
    onlineSeconds: number,
  ) {
    await this.assertFleet();
    const params: unknown[] = [onlineSeconds, SYSTEM_TENANT_ID, SYSTEM_TENANT_ID, partnerId];
    const base = `select x.* from (select u.*, d.id device_id, d.lifecycle_status, d.last_seen, d.signal_strength, d.battery_level, d.protocol,
        d.firmware_version, f.request_id failed_request_id,
        coalesce(f.tenant_id, d.tenant_id) customer_tenant_id,
        coalesce(f.assigned_at, d.assigned_at, u.reviewed_at) assigned_at,
        case when f.request_id is not null then 'failed'
          when d.lifecycle_status = 'suspended' then 'suspended'
          when d.lifecycle_status not in ('faulty', 'decommissioned') and d.last_seen > now() - make_interval(secs => ?) then 'active'
          else 'inactive' end device_status
      from (${this.unitsSql()}) u
      left join fleet_devices d on d.imei = u.imei
      left join lateral (select r.id request_id, r.tenant_id, o.paid_at assigned_at from device_stock_offer_units ou
        join device_stock_offers o on o.id = ou.offer_id join device_stock_waitlist r on r.id = o.request_id
        where ou.device_id = d.id and ou.state = 'paid' and ou.auto_assignment_failed_at is not null
        order by o.paid_at desc limit 1) f on true
      where u.state = 'deployed' or f.request_id is not null) x`;
    const named = `select y.*, coalesce(
        (select s.branding->>'organizationName' from auth_organization_settings s where s.tenant_id = y.customer_tenant_id),
        (select o.company->>'companyName' from system_tenant_onboardings o where o.tenant_id = y.customer_tenant_id),
        (select w.organisation from device_stock_waitlist w where w.tenant_id = y.customer_tenant_id order by w.joined_at nulls last limit 1)) tenant_name,
        (select o.organization_type from system_tenant_onboardings o where o.tenant_id = y.customer_tenant_id) tenant_type
      from (${base}) y`;
    const where: string[] = [];
    const filterParams: unknown[] = [];
    if (filters.modelId) { where.push('model_id = ?'); filterParams.push(filters.modelId); }
    if (filters.status) { where.push('device_status = ?'); filterParams.push(filters.status); }
    if (filters.tenantId) { where.push('customer_tenant_id = ?'); filterParams.push(filters.tenantId); }
    if (filters.seenWithinDays) { where.push('last_seen > now() - make_interval(days => ?)'); filterParams.push(filters.seenWithinDays); }
    if (filters.search?.trim()) {
      where.push('(imei ilike ? or tenant_name ilike ? or manufacturer ilike ? or model ilike ?)');
      filterParams.push(...Array(4).fill(like(filters.search)));
    }
    const clause = where.length ? `where ${where.join(' and ')}` : '';
    const [rows, counts, tenants] = await Promise.all([
      this.sql(`select * from (${named}) z ${clause} order by assigned_at desc nulls last, imei limit ? offset ?`,
        [...params, ...filterParams, page.limit, (page.page - 1) * page.limit]),
      this.sql<{ device_status: PartnerDeviceStatus; n: number }>(
        `select device_status, count(*)::int n from (${named}) z group by device_status`, params),
      this.sql<{ id: string; name: string | null }>(
        `select distinct customer_tenant_id id, tenant_name name from (${named}) z where customer_tenant_id is not null order by 2`, params),
    ]);
    const [{ total }] = await this.sql<{ total: number }>(`select count(*)::int total from (${named}) z ${clause}`, [...params, ...filterParams]);
    const summary = { total: 0, active: 0, inactive: 0, suspended: 0, failed: 0 };
    for (const c of counts) { summary[c.device_status] = c.n; summary.total += c.n; }
    const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
    return {
      total,
      summary,
      tenants: tenants.map((t) => ({ id: t.id, name: t.name ?? '' })),
      items: rows.map((r) => ({
        id: r.id as string, imei: r.imei as string, deviceId: (r.device_id as string | null) ?? null,
        model: { id: r.model_id as string, manufacturer: r.manufacturer as string, model: r.model as string },
        status: r.device_status as PartnerDeviceStatus,
        lifecycleStatus: (r.lifecycle_status as string | null) ?? null,
        tenant: r.customer_tenant_id && r.customer_tenant_id !== SYSTEM_TENANT_ID
          ? { id: r.customer_tenant_id as string, name: (r.tenant_name as string | null) ?? '', type: (r.tenant_type as string | null) ?? null }
          : null,
        assignedAt: iso(r.assigned_at),
        lastSeenAt: iso(r.last_seen),
        signalStrength: (r.signal_strength as number | null) ?? null,
        batteryLevel: (r.battery_level as number | null) ?? null,
        protocol: (r.protocol as string | null) ?? null,
        firmwareVersion: (r.firmware_version as string | null) || null,
        failedRequestId: (r.failed_request_id as string | null) ?? null,
        createdAt: new Date(r.created_at).toISOString(),
      })),
    };
  }

  /** When each model's last unit left free stock: held for an offer or moved to a customer. */
  async lastStockOutflow(partnerId: string): Promise<Map<string, Date>> {
    await this.assertFleet();
    const rows = await this.sql<{ model_id: string; at: string | null }>(`select r.partner_model_id model_id, max(greatest(d.held_at, d.assigned_at)) at
      from device_partner_restocks r join fleet_devices d on d.imei = r.imei
      where r.partner_id = ? and r.status = 'approved' group by r.partner_model_id`, [partnerId]);
    return new Map(rows.filter((r) => r.at).map((r) => [r.model_id, new Date(r.at!)]));
  }

  /** The fleet device ids among `deviceIds` that are this partner's approved units. */
  async partnerDeviceIds(partnerId: string, deviceIds: string[]): Promise<Set<string>> {
    if (!deviceIds.length) return new Set();
    await this.assertFleet();
    const rows = await this.sql<{ id: string }>(`select d.id from fleet_devices d join device_partner_restocks r on r.imei = d.imei
      where r.partner_id = ? and r.status = 'approved' and d.id in (select jsonb_array_elements_text(?::jsonb))`, [partnerId, json(deviceIds)]);
    return new Set(rows.map((r) => r.id));
  }

  async reviewRestocks(ids: string[], status: 'approved' | 'rejected', reviewer: string, reason: string | null): Promise<void> {
    await this.sql(`update device_partner_restocks set status = ?, rejection_reason = ?, reviewed_by = ?, reviewed_at = now()
      where status = 'pending' and id::text in (select jsonb_array_elements_text(?::jsonb))`, [status, reason, reviewer, json(ids)]);
  }
}
