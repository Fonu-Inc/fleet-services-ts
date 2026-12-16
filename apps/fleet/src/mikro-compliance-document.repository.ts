import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { getFleetOrm, ComplianceDocumentRecord } from "./contexts/fleet/shared/infrastructure/persistence/fleet-orm";
import type {
  ComplianceDocumentFilters,
  ComplianceDocumentRepository,
  StoredComplianceDocument,
} from "./compliance-document.repository";
import { pgTextArray } from "@shared/db";

@Injectable()
export class MikroComplianceDocumentRepository implements ComplianceDocumentRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async save(doc: StoredComplianceDocument): Promise<void> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    await em.upsert(ComplianceDocumentRecord, doc as unknown as ComplianceDocumentRecord);
  }

  async findById(id: string, tenantId: string): Promise<StoredComplianceDocument | null> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const rec = await em.findOne(ComplianceDocumentRecord, { id, tenantId });
    return rec ? (rec as unknown as StoredComplianceDocument) : null;
  }

  async findAllByTenant(tenantId: string, filters?: ComplianceDocumentFilters): Promise<StoredComplianceDocument[]> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const where: Record<string, unknown> = { tenantId };
    if (filters?.vehicleIds) where.vehicleId = { $in: filters.vehicleIds };
    else if (filters?.vehicleId) where.vehicleId = filters.vehicleId;
    if (filters?.documentType) where.documentType = filters.documentType;
    if (!filters?.includeSuperseded) where.supersededAt = null;
    const records = await em.find(ComplianceDocumentRecord, where as any);
    let result = records as unknown as StoredComplianceDocument[];
    if (filters?.search) {
      const q = filters.search.toLowerCase();
      result = result.filter((r) =>
        r.documentName.toLowerCase().includes(q)
        || r.documentType.toLowerCase().includes(q)
        || (r.documentNumber ?? "").toLowerCase().includes(q),
      );
    }
    if (filters?.issueDateFrom) result = result.filter((r) => (r.issueDate ?? "") >= filters.issueDateFrom!);
    if (filters?.issueDateTo) result = result.filter((r) => (r.issueDate ?? "") <= filters.issueDateTo!);
    if (filters?.expiryDateFrom) result = result.filter((r) => (r.expiryDate ?? "") >= filters.expiryDateFrom!);
    if (filters?.expiryDateTo) result = result.filter((r) => (r.expiryDate ?? "") <= filters.expiryDateTo!);
    return result;
  }

  async deleteById(id: string, tenantId: string): Promise<void> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    await em.nativeDelete(ComplianceDocumentRecord, { id, tenantId });
  }

  async findDueForReminder(today: string): Promise<StoredComplianceDocument[]> {
    return this.query(
      `select c.* from fleet_compliance_documents c
        cross join lateral (select case when c.expiry_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          then c.expiry_date::date - ?::date end as days_left) l
        where c.superseded_at is null
          and l.days_left between 0 and 30
          and (case when l.days_left <= 1 then 1 when l.days_left <= 7 then 7 when l.days_left <= 14 then 14 else 30 end)
            < coalesce(c.last_reminder_offset, 2147483647)
        order by c.tenant_id asc, c.expiry_date asc`,
      [today],
    );
  }

  async markReminded(reminders: { id: string; offset: number }[], sentAt: Date): Promise<void> {
    if (reminders.length === 0) return;
    const orm = await getFleetOrm(this.config.db);
    const connection = orm.em.getConnection();
    for (const offset of new Set(reminders.map((r) => r.offset))) {
      const ids = reminders.filter((r) => r.offset === offset).map((r) => r.id);
      await connection.execute(
        `update fleet_compliance_documents set reminder_sent_at = ?, last_reminder_offset = ? where id = any(?::text[])`,
        [sentAt, offset, pgTextArray(ids)],
      );
    }
  }

  async findExpiredUnalerted(today: string): Promise<StoredComplianceDocument[]> {
    return this.query(
      `select * from fleet_compliance_documents
        where vehicle_id is not null and expiry_date is not null and expiry_date < ? and expired_alerted_at is null and superseded_at is null
        order by tenant_id asc, expiry_date asc`,
      [today],
    );
  }

  async markExpiredAlerted(ids: string[], at: Date): Promise<void> {
    if (ids.length === 0) return;
    const orm = await getFleetOrm(this.config.db);
    await orm.em.getConnection().execute(
      `update fleet_compliance_documents set expired_alerted_at = ? where id = any(?::text[])`,
      [at, pgTextArray(ids)],
    );
  }

  private async query(sql: string, params: unknown[]): Promise<StoredComplianceDocument[]> {
    const em = (await getFleetOrm(this.config.db)).em.fork();
    const rows = await em.getConnection().execute<Record<string, unknown>[]>(sql, params);
    return rows.map((row) => em.map(ComplianceDocumentRecord, row) as unknown as StoredComplianceDocument);
  }
}
