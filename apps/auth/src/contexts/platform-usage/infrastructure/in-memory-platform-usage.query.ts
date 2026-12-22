import { Injectable } from '@nestjs/common';
import type {
  InvoiceView,
  PlatformUsageQuery,
  ReconciliationFigures,
  ReconciliationView,
  UsageEventDetail,
  UsageEventPage,
  UsageEventView,
  UsageTotalsRow,
} from '../domain/platform-usage-query';

export class UsageQueryUnavailableError extends Error {
  constructor() {
    super('Platform cost reports need the database backend');
  }
}

/** The cost log is read only from the database; in-memory runs see an empty log. */
@Injectable()
export class InMemoryPlatformUsageQuery implements PlatformUsageQuery {
  async list(_filters: unknown, page: number, limit: number): Promise<UsageEventPage> {
    return { items: [], total: 0, page, limit };
  }

  async get(): Promise<UsageEventDetail | null> {
    return null;
  }

  async *each(): AsyncGenerator<UsageEventView[]> {
    return;
  }

  async totals(): Promise<UsageTotalsRow[]> {
    return [];
  }

  async invoices(): Promise<InvoiceView[]> {
    return [];
  }

  async reconciliations(): Promise<ReconciliationView[]> {
    return [];
  }

  async withReconciliationLock<T>(_input: unknown, _write: (figures: ReconciliationFigures) => Promise<T>): Promise<T> {
    throw new UsageQueryUnavailableError();
  }

  async storedBytesByTenant(): Promise<Array<{ tenantId: string; bytes: number }>> {
    return [];
  }
}
