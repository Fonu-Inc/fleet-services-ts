import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { isUUID } from 'class-validator';
import {
  BundleAllocationRecord,
  getAuthOrm,
} from './contexts/auth/session/infrastructure/persistence/auth-orm';
import {
  EXPIRING_WITHIN_DAYS,
  type BundleAllocationFilters,
  type BundleAllocationRepository,
  type StoredBundleAllocation,
  type UsageTrackedAllocation,
} from './bundle-allocation.repository';

function toStored(r: BundleAllocationRecord): StoredBundleAllocation {
  return {
    id: r.id,
    tenantId: r.tenantId,
    mobileNumber: r.mobileNumber,
    bundleId: r.bundleId,
    dataUsedMb: Number(r.dataUsedMb),
    dataTotalMb: Number(r.dataTotalMb),
    activatedAt: r.activatedAt,
    expiresAt: r.expiresAt,
    status: r.status,
    paymentReference: r.paymentReference,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

@Injectable()
export class MikroBundleAllocationRepository implements BundleAllocationRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async findAll(filters?: BundleAllocationFilters): Promise<{ items: StoredBundleAllocation[]; total: number }> {
    const orm = await getAuthOrm(this.config.db);
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters?.tenantId !== undefined) { conditions.push('tenant_id = ?'); params.push(filters.tenantId); }
    if (filters?.status !== 'cancelled') conditions.push(`status <> 'cancelled'`);
    if (filters?.status === 'expiring') {
      conditions.push(`status = 'active' and expires_at >= now() and expires_at <= now() + (? * interval '1 day')`);
      params.push(EXPIRING_WITHIN_DAYS);
    } else if (filters?.status === 'expired') {
      conditions.push(`(status = 'expired' or expires_at < now())`);
    } else if (filters?.status === 'active') {
      conditions.push(`status = 'active' and (expires_at is null or expires_at >= now())`);
    } else if (filters?.status) {
      conditions.push('status = ?');
      params.push(filters.status);
    }
    if (filters?.search) {
      const q = `%${filters.search}%`;
      conditions.push('(mobile_number ilike ? or bundle_id in (select id from bundle_catalog where code ilike ? or name ilike ?))');
      params.push(q, q, q);
    }
    if (filters?.billingCycles?.length) {
      const cycles = filters.billingCycles.map((c) => c.toLowerCase());
      conditions.push(`bundle_id in (select id from bundle_catalog where lower(billing_cycle) in (${cycles.map(() => '?').join(', ')}))`);
      params.push(...cycles);
    }

    const where = conditions.length ? `where ${conditions.join(' and ')}` : '';

    const page = filters?.page ?? 1;
    const limit = filters?.limit ?? 50;
    const offset = (page - 1) * limit;
    const [countRows, rows] = await Promise.all([
      orm.em.getConnection().execute<Array<{ count: string }>>(
        `select count(*)::int as count from bundle_allocations ${where}`,
        params,
      ),
      orm.em.getConnection().execute<BundleAllocationRecord[]>(
        `select * from bundle_allocations ${where} order by created_at desc limit ? offset ?`,
        [...params, limit, offset],
      ),
    ]);
    const total = Number(countRows[0]?.count ?? 0);
    const em = orm.em.fork();
    return { items: rows.map((r) => toStored(em.map(BundleAllocationRecord, r))), total };
  }

  async findById(id: string): Promise<StoredBundleAllocation | null> {
    // id column is uuid: postgres rejects any other string instead of matching nothing
    if (!isUUID(id)) return null;
    const orm = await getAuthOrm(this.config.db);
    const em = orm.em.fork();
    const record = await em.findOne(BundleAllocationRecord, { id });
    return record ? toStored(record) : null;
  }

  async findByPaymentReference(tenantId: string, paymentReference: string): Promise<StoredBundleAllocation[]> {
    const orm = await getAuthOrm(this.config.db);
    const records = await orm.em.fork().find(BundleAllocationRecord, { tenantId, paymentReference }, { orderBy: { createdAt: 'asc' } });
    return records.map(toStored);
  }

  async save(allocation: StoredBundleAllocation): Promise<void> {
    const orm = await getAuthOrm(this.config.db);
    const em = orm.em.fork();
    await em.upsert(BundleAllocationRecord, allocation as unknown as BundleAllocationRecord);
  }

  async countByStatus(tenantId: string): Promise<Record<string, number>> {
    const orm = await getAuthOrm(this.config.db);
    const rows = await orm.em.getConnection().execute<Array<{ status: string; count: string }>>(
      `select case when status = 'active' and expires_at < now() then 'expired' else status end as status, count(*)::int as count
       from bundle_allocations where tenant_id = ? group by 1`,
      [tenantId],
    );
    const counts: Record<string, number> = {};
    for (const row of rows) counts[row.status] = Number(row.count);
    return counts;
  }

  async findExpiringWithin(tenantId: string, days: number): Promise<StoredBundleAllocation[]> {
    const orm = await getAuthOrm(this.config.db);
    const rows = await orm.em.getConnection().execute<BundleAllocationRecord[]>(
      `select * from bundle_allocations
       where tenant_id = ? and status = 'active' and expires_at >= now() and expires_at <= now() + (? * interval '1 day')`,
      [tenantId, days],
    );
    const em = orm.em.fork();
    return rows.map((r) => toStored(em.map(BundleAllocationRecord, r)));
  }

  async sumDataUsedByBundle(
    tenantId: string,
    window?: { start: Date; end: Date },
  ): Promise<Array<{ bundleId: string; usedMb: number; totalMb: number }>> {
    const orm = await getAuthOrm(this.config.db);
    const inWindow = window
      ? ' and (activated_at is null or activated_at <= ?) and (expires_at is null or expires_at >= ?)'
      : '';
    const rows = await orm.em.getConnection().execute<Array<{ bundle_id: string; used_mb: string; total_mb: string }>>(
      `select bundle_id, sum(data_used_mb)::numeric as used_mb, sum(data_total_mb)::numeric as total_mb
       from bundle_allocations where tenant_id = ? and status <> 'cancelled'${inWindow} group by bundle_id`,
      window ? [tenantId, window.end, window.start] : [tenantId],
    );
    return rows.map((r) => ({ bundleId: r.bundle_id, usedMb: Number(r.used_mb), totalMb: Number(r.total_mb) }));
  }

  async expireDue(now: Date): Promise<number> {
    const orm = await getAuthOrm(this.config.db);
    const result = (await orm.em.getConnection().execute(
      `update bundle_allocations set status = 'expired', updated_at = ? where status = 'active' and expires_at < ?`,
      [now, now],
      'run',
    )) as unknown as { affectedRows: number };
    return result.affectedRows;
  }

  async findActiveForUsage(now: Date): Promise<UsageTrackedAllocation[]> {
    const orm = await getAuthOrm(this.config.db);
    const rows = await orm.em.getConnection().execute<Array<{
      id: string; tenant_id: string; mobile_number: string; carrier_id: string | null; data_total_mb: string;
    }>>(
      `select a.id, a.tenant_id, a.mobile_number, c.carrier_id, a.data_total_mb
       from bundle_allocations a left join bundle_catalog c on c.id = a.bundle_id
       where a.status = 'active' and (a.expires_at is null or a.expires_at >= ?)`,
      [now],
    );
    return rows.map((r) => ({
      id: r.id,
      tenantId: r.tenant_id,
      mobileNumber: r.mobile_number,
      carrierId: r.carrier_id ?? '',
      dataTotalMb: Number(r.data_total_mb),
    }));
  }

  async recordUsage(id: string, usedMb: number, now: Date): Promise<boolean> {
    if (!isUUID(id)) return false;
    const orm = await getAuthOrm(this.config.db);
    const result = (await orm.em.getConnection().execute(
      `update bundle_allocations
       set data_used_mb = greatest(data_used_mb, least(?, data_total_mb)), updated_at = ?
       where id = ? and status = 'active'`,
      [Math.max(0, usedMb), now, id],
      'run',
    )) as unknown as { affectedRows: number };
    return result.affectedRows > 0;
  }
}
