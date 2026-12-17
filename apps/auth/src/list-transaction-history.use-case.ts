import { Inject, Injectable } from '@nestjs/common';
import { TOKEN_SERVICE, USER_REPOSITORY, ForbiddenError } from './contexts/auth/session';
import { resolveActorUser } from './contexts/auth/session/application/use-cases/support/resolve-actor-user';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { BUNDLE_CATALOG_REPOSITORY, findBundlesByIds, type BundleCatalogRepository } from './bundle-catalog.repository';
import {
  TRANSACTION_HISTORY_REPOSITORY,
  type TransactionHistoryFilters,
  type TransactionHistoryRepository,
  type TransactionHistoryRow,
  type TransactionHistoryStatus,
  type TransactionHistoryType,
} from './transaction-history.repository';
import { buildExport } from './export.helper';

export type TransactionHistoryQuery = {
  search?: string;
  status?: TransactionHistoryStatus;
  type?: TransactionHistoryType;
  carriers?: string[];
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
  format?: 'csv' | 'xlsx';
};

const EXPORT_HEADERS = ['Date', 'Type', 'Description', 'Mobile Number', 'Reference', 'Status', 'Amount (NGN)', 'Balance After (NGN)'];
const EXPORT_LIMIT = 10000;

@Injectable()
export class ListTransactionHistoryUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(TRANSACTION_HISTORY_REPOSITORY) private readonly history: TransactionHistoryRepository,
    @Inject(BUNDLE_CATALOG_REPOSITORY) private readonly bundleCatalogRepository: BundleCatalogRepository,
  ) {}

  async execute(accessToken: string, query: TransactionHistoryQuery = {}) {
    const { items, total } = await this.history.list(await this.tenantId(accessToken), {
      ...(await this.filters(query)),
      page: query.page,
      limit: query.limit,
    });
    return { status: true, message: 'success', data: { items: await this.present(items), total } };
  }

  async export(accessToken: string, query: TransactionHistoryQuery = {}) {
    const { items } = await this.history.list(await this.tenantId(accessToken), {
      ...(await this.filters(query)),
      page: 1,
      limit: EXPORT_LIMIT,
    });
    const rows = (await this.present(items)).map((item) => [
      item.createdAt,
      item.type,
      item.description,
      item.mobileNumbers.join('; '),
      item.paymentReference ?? item.reference ?? '',
      item.status,
      (item.direction === 'credit' ? item.amount : -item.amount).toFixed(2),
      item.balanceAfter == null ? '' : item.balanceAfter.toFixed(2),
    ]);
    const { buffer, contentType, ext } = await buildExport(query.format ?? 'csv', EXPORT_HEADERS, rows, 'Transaction History');
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    return { buffer, contentType, filename: `transaction-history-${timestamp}.${ext}` };
  }

  private async present(rows: TransactionHistoryRow[]) {
    const bundles = await findBundlesByIds(this.bundleCatalogRepository, rows.flatMap((r) => (r.bundleId ? [r.bundleId] : [])));
    return rows.map((r) => {
      const bundle = r.bundleId ? bundles.get(r.bundleId) : undefined;
      return {
        id: r.id,
        type: r.type,
        category: r.category,
        direction: r.direction,
        description: r.type === 'bundle' ? bundle?.name || r.reason || r.bundleId || '' : r.reason ?? '',
        reference: r.reference,
        mobileNumbers: r.mobileNumbers,
        bundle: r.bundleId
          ? { id: r.bundleId, code: bundle?.code ?? '', name: bundle?.name ?? '', carrier: bundle?.carrierId ?? '' }
          : null,
        amount: r.amountKobo / 100,
        balanceAfter: r.balanceAfterKobo == null ? null : r.balanceAfterKobo / 100,
        status: r.status,
        paymentReference: r.paymentReference,
        transactionIds: r.transactionIds,
        failureReason: r.failureReason,
        createdAt: r.createdAt.toISOString(),
      };
    });
  }

  private async filters(query: TransactionHistoryQuery): Promise<TransactionHistoryFilters> {
    return {
      search: query.search,
      status: query.status,
      type: query.type,
      bundleIds: await this.bundleIdsForCarriers(query.carriers),
      from: query.startDate ? new Date(query.startDate) : undefined,
      to: query.endDate ? new Date(query.endDate) : undefined,
    };
  }

  private async bundleIdsForCarriers(carriers?: string[]): Promise<string[] | undefined> {
    if (!carriers?.length) return undefined;
    const { items } = await this.bundleCatalogRepository.findAll({ carrierIds: carriers, limit: 10000 });
    return items.map((b) => b.id);
  }

  private async tenantId(accessToken: string): Promise<string> {
    const actor = await resolveActorUser(accessToken, this.tokenService, this.userRepository);
    if (actor.tenantId === 'system') throw new ForbiddenError('System actors do not hold a wallet');
    return actor.tenantId!;
  }
}
