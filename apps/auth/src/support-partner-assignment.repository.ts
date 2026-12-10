import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from './contexts/auth/session/infrastructure/persistence/auth-orm';

export type SupportPartnerAssignment = { tenantId: string; partnerUserId: string; assignedBy: string | null; assignedAt: Date };

export interface SupportPartnerAssignmentRepository {
  findAll(): Promise<SupportPartnerAssignment[]>;
  findByTenant(tenantId: string): Promise<SupportPartnerAssignment | null>;
  tenantsOf(partnerUserId: string): Promise<string[]>;
  /** Assigns, moves or (with null) clears one tenant's partner. */
  assign(tenantId: string, partnerUserId: string | null, assignedBy: string): Promise<void>;
  /** Makes these the partner's tenants: others of theirs are cleared, these move to them. */
  replaceTenants(partnerUserId: string, tenantIds: string[], assignedBy: string): Promise<void>;
  clearPartner(partnerUserId: string): Promise<number>;
}

export const SUPPORT_PARTNER_ASSIGNMENT_REPOSITORY = Symbol('SUPPORT_PARTNER_ASSIGNMENT_REPOSITORY');

type Row = { tenant_id: string; partner_user_id: string; assigned_by: string | null; assigned_at: Date | string };

const toAssignment = (row: Row): SupportPartnerAssignment => ({
  tenantId: row.tenant_id,
  partnerUserId: row.partner_user_id,
  assignedBy: row.assigned_by,
  assignedAt: new Date(row.assigned_at),
});

@Injectable()
export class MikroSupportPartnerAssignmentRepository implements SupportPartnerAssignmentRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async findAll(): Promise<SupportPartnerAssignment[]> {
    return (await this.run<Row[]>('select * from tenant_support_partners')).map(toAssignment);
  }

  async findByTenant(tenantId: string): Promise<SupportPartnerAssignment | null> {
    const [row] = await this.run<Row[]>('select * from tenant_support_partners where tenant_id = ?', [tenantId]);
    return row ? toAssignment(row) : null;
  }

  async tenantsOf(partnerUserId: string): Promise<string[]> {
    const rows = await this.run<Row[]>('select tenant_id from tenant_support_partners where partner_user_id = ?', [partnerUserId]);
    return rows.map((row) => row.tenant_id);
  }

  async assign(tenantId: string, partnerUserId: string | null, assignedBy: string): Promise<void> {
    if (!partnerUserId) {
      await this.run('delete from tenant_support_partners where tenant_id = ?', [tenantId]);
      return;
    }
    await this.run(
      `insert into tenant_support_partners (tenant_id, partner_user_id, assigned_by, assigned_at) values (?, ?, ?, now())
       on conflict (tenant_id) do update set partner_user_id = excluded.partner_user_id,
         assigned_by = excluded.assigned_by, assigned_at = excluded.assigned_at
       where tenant_support_partners.partner_user_id <> excluded.partner_user_id`,
      [tenantId, partnerUserId, assignedBy],
    );
  }

  async replaceTenants(partnerUserId: string, tenantIds: string[], assignedBy: string): Promise<void> {
    const orm = await getAuthOrm(this.config.db);
    await orm.em.fork().transactional(async (em) => {
      const connection = em.getConnection();
      if (tenantIds.length === 0) {
        await connection.execute('delete from tenant_support_partners where partner_user_id = ?', [partnerUserId]);
        return;
      }
      await connection.execute('delete from tenant_support_partners where partner_user_id = ? and tenant_id not in (?)', [
        partnerUserId,
        tenantIds,
      ]);
      for (const tenantId of tenantIds) {
        await connection.execute(
          `insert into tenant_support_partners (tenant_id, partner_user_id, assigned_by, assigned_at) values (?, ?, ?, now())
           on conflict (tenant_id) do update set partner_user_id = excluded.partner_user_id,
             assigned_by = excluded.assigned_by, assigned_at = excluded.assigned_at
           where tenant_support_partners.partner_user_id <> excluded.partner_user_id`,
          [tenantId, partnerUserId, assignedBy],
        );
      }
    });
  }

  async clearPartner(partnerUserId: string): Promise<number> {
    const rows = await this.run<Row[]>('delete from tenant_support_partners where partner_user_id = ? returning tenant_id', [partnerUserId]);
    return rows.length;
  }

  private async run<T = unknown>(sql: string, params: unknown[] = []): Promise<T> {
    const orm = await getAuthOrm(this.config.db);
    return orm.em.getConnection().execute(sql, params) as Promise<T>;
  }
}

@Injectable()
export class InMemorySupportPartnerAssignmentRepository implements SupportPartnerAssignmentRepository {
  private readonly rows = new Map<string, SupportPartnerAssignment>();

  async findAll(): Promise<SupportPartnerAssignment[]> {
    return [...this.rows.values()];
  }

  async findByTenant(tenantId: string): Promise<SupportPartnerAssignment | null> {
    return this.rows.get(tenantId) ?? null;
  }

  async tenantsOf(partnerUserId: string): Promise<string[]> {
    return [...this.rows.values()].filter((row) => row.partnerUserId === partnerUserId).map((row) => row.tenantId);
  }

  async assign(tenantId: string, partnerUserId: string | null, assignedBy: string): Promise<void> {
    if (!partnerUserId) {
      this.rows.delete(tenantId);
      return;
    }
    if (this.rows.get(tenantId)?.partnerUserId === partnerUserId) return;
    this.rows.set(tenantId, { tenantId, partnerUserId, assignedBy, assignedAt: new Date() });
  }

  async replaceTenants(partnerUserId: string, tenantIds: string[], assignedBy: string): Promise<void> {
    for (const tenantId of await this.tenantsOf(partnerUserId)) {
      if (!tenantIds.includes(tenantId)) this.rows.delete(tenantId);
    }
    for (const tenantId of tenantIds) await this.assign(tenantId, partnerUserId, assignedBy);
  }

  async clearPartner(partnerUserId: string): Promise<number> {
    const mine = await this.tenantsOf(partnerUserId);
    mine.forEach((tenantId) => this.rows.delete(tenantId));
    return mine.length;
  }
}
