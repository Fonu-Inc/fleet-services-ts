import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';

export type OwedAllocation = { applicationId: string; tenantId: string; owed: number; notifiedQuantity: number };

type OwedRow = { application_id: string; tenant_id: string; owed: number | string; stock_notified_quantity: number | string };
type AlertedRow = { alerted_owed: number | string | null };

/** The unpaid waitlist; notification does not reserve or assign devices. */
@Injectable()
export class ApplicationDeviceAllocationLedger {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private async connection() {
    if (this.config.persistence.backend === 'in-memory') return null;
    const orm = await getAuthOrm(this.config.db);
    return orm.em.getConnection();
  }

  async record(applicationId: string, tenantId: string, requested: number, owed: number, initialBillable?: number): Promise<void> {
    const connection = await this.connection();
    if (!connection) return;
    await connection.execute(
      `insert into onboarding_device_allocations (application_id, tenant_id, requested, owed, initial_billable, created_at, updated_at)
       values (?, ?, ?, ?, ?, now(), now())
       on conflict (application_id) do update set
         requested = excluded.requested,
         owed = excluded.owed,
         initial_billable = coalesce(onboarding_device_allocations.initial_billable, excluded.initial_billable),
         stock_notified_quantity = case when excluded.owed = 0 then 0 else onboarding_device_allocations.stock_notified_quantity end,
         alerted_owed = case when excluded.owed = 0 then null else onboarding_device_allocations.alerted_owed end,
         updated_at = now()`,
      [applicationId, tenantId, requested, owed, initialBillable ?? null],
    );
  }

  async initialBillable(applicationId: string, tenantId: string): Promise<number | null> {
    const connection = await this.connection();
    if (!connection) return null;
    const [row] = await connection.execute<{ initial_billable: number | null }[]>(
      'select initial_billable from onboarding_device_allocations where application_id = ? and tenant_id = ?',
      [applicationId, tenantId],
    );
    return row?.initial_billable ?? null;
  }

  async listOwed(limit: number): Promise<OwedAllocation[]> {
    const connection = await this.connection();
    if (!connection) return [];
    const rows = await connection.execute<OwedRow[]>(
      'select application_id, tenant_id, owed, stock_notified_quantity from onboarding_device_allocations where owed > 0 order by created_at asc, application_id asc limit ?',
      [limit],
    );
    return rows.map((row) => ({
      applicationId: row.application_id,
      tenantId: row.tenant_id,
      owed: Number(row.owed),
      notifiedQuantity: Number(row.stock_notified_quantity),
    }));
  }

  async markStockNotified(applicationId: string, quantity: number): Promise<void> {
    const connection = await this.connection();
    if (!connection) return;
    await connection.execute(
      'update onboarding_device_allocations set stock_notified_quantity = greatest(stock_notified_quantity, ?) where application_id = ? and owed > 0',
      [quantity, applicationId],
    );
  }

  async alertedOwed(applicationId: string): Promise<number | null> {
    const connection = await this.connection();
    if (!connection) return null;
    const [row] = await connection.execute<AlertedRow[]>(
      'select alerted_owed from onboarding_device_allocations where application_id = ?',
      [applicationId],
    );
    return row?.alerted_owed == null ? null : Number(row.alerted_owed);
  }

  async markAlerted(applicationId: string, owed: number): Promise<void> {
    const connection = await this.connection();
    if (!connection) return;
    await connection.execute(
      'update onboarding_device_allocations set alerted_owed = ? where application_id = ?',
      [owed, applicationId],
    );
  }
}
