import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type { BillingCycle } from '@auth/onboarding/domain/billing-cycle';

export type PriceChangeStatus = 'pending' | 'accepted' | 'withdrawn';

export type StoredTenantPriceChange = {
  id: string;
  tenantId: string;
  planCode: string;
  billingCycle: BillingCycle;
  oldPerDeviceNgn: number;
  newPerDeviceNgn: number;
  status: PriceChangeStatus;
  /** Last day to accept, Lagos calendar. */
  deadline: string;
  demotedAt: Date | null;
  acceptedAt: Date | null;
  signerName: string | null;
  signerUserId: string | null;
  signerIp: string | null;
  createdAt: Date;
};

export type PendingPriceChangeInput = Pick<
  StoredTenantPriceChange,
  'tenantId' | 'planCode' | 'billingCycle' | 'oldPerDeviceNgn' | 'newPerDeviceNgn' | 'deadline'
>;

export type PriceSigner = { name: string; userId: string; ip: string | null; at: Date };

export interface SubscriptionLifecycleRepository {
  autoRenew(tenantId: string): Promise<boolean>;
  setAutoRenew(tenantId: string, enabled: boolean, userId: string): Promise<void>;
  phonesFor(tenantId: string): Promise<string[]>;
  pendingPriceChange(tenantId: string, planCode: string): Promise<StoredTenantPriceChange | null>;
  /** Every pending change, or only the tenant's. */
  listPendingPriceChanges(tenantId?: string): Promise<StoredTenantPriceChange[]>;
  /** Inserts or replaces the tenant's pending change for the plan, keeping one per plan. */
  savePendingPriceChange(input: PendingPriceChangeInput): Promise<StoredTenantPriceChange>;
  withdrawPriceChange(id: string): Promise<void>;
  /** Null when the change is not the tenant's or no longer pending. */
  acceptPriceChange(tenantId: string, id: string, signer: PriceSigner): Promise<StoredTenantPriceChange | null>;
  markDemoted(id: string, at: Date): Promise<void>;
  hasOverduePriceChange(tenantId: string, today: string): Promise<boolean>;
}

export const SUBSCRIPTION_LIFECYCLE_REPOSITORY = Symbol('SUBSCRIPTION_LIFECYCLE_REPOSITORY');

type Row = Record<string, unknown>;

const COLUMNS = `id, tenant_id, plan_code, billing_cycle, old_per_device_ngn, new_per_device_ngn, status,
  to_char(deadline, 'YYYY-MM-DD') as deadline, demoted_at, accepted_at, signer_name, signer_user_id, signer_ip, created_at`;

const dateOrNull = (value: unknown) => (value ? new Date(value as string) : null);
const textOrNull = (value: unknown) => (value == null ? null : String(value));

function toChange(row: Row): StoredTenantPriceChange {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    planCode: String(row.plan_code),
    billingCycle: row.billing_cycle === 'monthly' ? 'monthly' : 'annual',
    oldPerDeviceNgn: Number(row.old_per_device_ngn),
    newPerDeviceNgn: Number(row.new_per_device_ngn),
    status: row.status as PriceChangeStatus,
    deadline: String(row.deadline),
    demotedAt: dateOrNull(row.demoted_at),
    acceptedAt: dateOrNull(row.accepted_at),
    signerName: textOrNull(row.signer_name),
    signerUserId: textOrNull(row.signer_user_id),
    signerIp: textOrNull(row.signer_ip),
    createdAt: new Date(row.created_at as string),
  };
}

@Injectable()
export class MikroSubscriptionLifecycleRepository implements SubscriptionLifecycleRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async autoRenew(tenantId: string): Promise<boolean> {
    const rows = await this.run(`select auto_renew from tenant_billing_preferences where tenant_id = ?`, [tenantId]);
    return rows[0] ? Boolean(rows[0].auto_renew) : true;
  }

  async setAutoRenew(tenantId: string, enabled: boolean, userId: string): Promise<void> {
    await this.run(
      `insert into tenant_billing_preferences (tenant_id, auto_renew, updated_by, updated_at) values (?, ?, ?, now())
       on conflict (tenant_id) do update set auto_renew = excluded.auto_renew, updated_by = excluded.updated_by, updated_at = now()`,
      [tenantId, enabled, userId],
    );
  }

  async phonesFor(tenantId: string): Promise<string[]> {
    const rows = await this.run(
      `select phone from (
         select nullif(trim(bi.phone), '') as phone from tenant_business_info bi where bi.tenant_id = ?
         union all
         select * from (select nullif(trim(a.organization_phone), '') from onboarding_applications a
                        where a.tenant_id = ? order by a.created_at desc limit 1) latest
       ) phones where phone is not null`,
      [tenantId, tenantId],
    );
    return [...new Set(rows.map((row) => String(row.phone)))];
  }

  async pendingPriceChange(tenantId: string, planCode: string): Promise<StoredTenantPriceChange | null> {
    const rows = await this.run(
      `select ${COLUMNS} from tenant_price_changes where tenant_id = ? and plan_code = ? and status = 'pending'`,
      [tenantId, planCode],
    );
    return rows[0] ? toChange(rows[0]) : null;
  }

  async listPendingPriceChanges(tenantId?: string): Promise<StoredTenantPriceChange[]> {
    const rows = await this.run(
      `select ${COLUMNS} from tenant_price_changes where status = 'pending' ${tenantId ? 'and tenant_id = ?' : ''}
       order by created_at`,
      tenantId ? [tenantId] : [],
    );
    return rows.map(toChange);
  }

  async savePendingPriceChange(input: PendingPriceChangeInput): Promise<StoredTenantPriceChange> {
    const rows = await this.run(
      `insert into tenant_price_changes (tenant_id, plan_code, billing_cycle, old_per_device_ngn, new_per_device_ngn, deadline)
       values (?, ?, ?, ?, ?, ?::date)
       on conflict (tenant_id, plan_code) where status = 'pending' do update set
         billing_cycle = excluded.billing_cycle, new_per_device_ngn = excluded.new_per_device_ngn,
         deadline = excluded.deadline, updated_at = now()
       returning ${COLUMNS}`,
      [input.tenantId, input.planCode, input.billingCycle, input.oldPerDeviceNgn, input.newPerDeviceNgn, input.deadline],
    );
    return toChange(rows[0]);
  }

  async withdrawPriceChange(id: string): Promise<void> {
    await this.run(
      `update tenant_price_changes set status = 'withdrawn', updated_at = now() where id = ? and status = 'pending'`,
      [id],
    );
  }

  async acceptPriceChange(tenantId: string, id: string, signer: PriceSigner): Promise<StoredTenantPriceChange | null> {
    const rows = await this.run(
      `update tenant_price_changes set status = 'accepted', accepted_at = ?, signer_name = ?, signer_user_id = ?,
         signer_ip = ?, updated_at = now()
       where id::text = ? and tenant_id = ? and status = 'pending'
       returning ${COLUMNS}`,
      [signer.at, signer.name, signer.userId, signer.ip, id, tenantId],
    );
    return rows[0] ? toChange(rows[0]) : null;
  }

  async markDemoted(id: string, at: Date): Promise<void> {
    await this.run(`update tenant_price_changes set demoted_at = ?, updated_at = now() where id = ?`, [at, id]);
  }

  async hasOverduePriceChange(tenantId: string, today: string): Promise<boolean> {
    const rows = await this.run(
      `select 1 from tenant_price_changes where tenant_id = ? and status = 'pending' and deadline < ?::date limit 1`,
      [tenantId, today],
    );
    return rows.length > 0;
  }

  private async run(sql: string, params: unknown[]): Promise<Row[]> {
    const orm = await getAuthOrm(this.config.db);
    return orm.em.fork().getConnection().execute<Row[]>(sql, params);
  }
}

@Injectable()
export class InMemorySubscriptionLifecycleRepository implements SubscriptionLifecycleRepository {
  readonly preferences = new Map<string, boolean>();
  readonly phones = new Map<string, string[]>();
  readonly changes: StoredTenantPriceChange[] = [];

  async autoRenew(tenantId: string): Promise<boolean> {
    return this.preferences.get(tenantId) ?? true;
  }

  async setAutoRenew(tenantId: string, enabled: boolean): Promise<void> {
    this.preferences.set(tenantId, enabled);
  }

  async phonesFor(tenantId: string): Promise<string[]> {
    return this.phones.get(tenantId) ?? [];
  }

  async pendingPriceChange(tenantId: string, planCode: string): Promise<StoredTenantPriceChange | null> {
    return this.changes.find((c) => c.tenantId === tenantId && c.planCode === planCode && c.status === 'pending') ?? null;
  }

  async listPendingPriceChanges(tenantId?: string): Promise<StoredTenantPriceChange[]> {
    return this.changes.filter((c) => c.status === 'pending' && (!tenantId || c.tenantId === tenantId));
  }

  async savePendingPriceChange(input: PendingPriceChangeInput): Promise<StoredTenantPriceChange> {
    const existing = await this.pendingPriceChange(input.tenantId, input.planCode);
    if (existing) {
      Object.assign(existing, {
        billingCycle: input.billingCycle,
        newPerDeviceNgn: input.newPerDeviceNgn,
        deadline: input.deadline,
      });
      return { ...existing };
    }
    const created: StoredTenantPriceChange = {
      ...input,
      id: randomUUID(),
      status: 'pending',
      demotedAt: null,
      acceptedAt: null,
      signerName: null,
      signerUserId: null,
      signerIp: null,
      createdAt: new Date(),
    };
    this.changes.push(created);
    return { ...created };
  }

  async withdrawPriceChange(id: string): Promise<void> {
    const change = this.changes.find((c) => c.id === id && c.status === 'pending');
    if (change) change.status = 'withdrawn';
  }

  async acceptPriceChange(tenantId: string, id: string, signer: PriceSigner): Promise<StoredTenantPriceChange | null> {
    const change = this.changes.find((c) => c.id === id && c.tenantId === tenantId && c.status === 'pending');
    if (!change) return null;
    Object.assign(change, {
      status: 'accepted',
      acceptedAt: signer.at,
      signerName: signer.name,
      signerUserId: signer.userId,
      signerIp: signer.ip,
    });
    return { ...change };
  }

  async markDemoted(id: string, at: Date): Promise<void> {
    const change = this.changes.find((c) => c.id === id);
    if (change) change.demotedAt = at;
  }

  async hasOverduePriceChange(tenantId: string, today: string): Promise<boolean> {
    return this.changes.some((c) => c.tenantId === tenantId && c.status === 'pending' && c.deadline < today);
  }
}
