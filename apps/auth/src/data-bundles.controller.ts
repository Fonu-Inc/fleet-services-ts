import {
  Res,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  BadRequestException,
  ConflictException,
  Post,
  Inject,
  Headers,
  StreamableFile,
  UnauthorizedException,
  Query,
  UseGuards,
  Delete,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { assertAnalyticsRange } from './analytics-range.validation';
import {
  ApiOkResponse,
  ApiQuery,
  ApiTags,
  ApiProduces,
  ApiBearerAuth,
  ApiOperation,
  ApiCreatedResponse,
} from '@nestjs/swagger';
import { RequireIdempotency, IdempotencyGuard } from '@shared/rbac';
import { ActivityLogService } from './activity-log.service';
import { AllocateBundleUseCase, AllocationReferenceError, PurchaseInProgressError, PurchaseRefundedError } from './allocate-bundle.use-case';
import { InsufficientWalletBalanceError } from './charge-usage.use-case';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { on, rethrowAs } from '@shared/errors';
import { bearerToken } from './billing-controller.support';
import { InvalidAccessTokenError } from './contexts/auth/session';
import { SpendingLimitExceededError } from './spending-limit.service';
import { TopUpAmountOutOfRangeError } from './topup-wallet.use-case';
import { ListWalletLedgerUseCase } from './list-wallet-ledger.use-case';
import { WALLET_LEDGER_CATEGORIES, type WalletLedgerCategory, type WalletLedgerDirection } from './wallet-ledger.repository';
import { DisableAutoTopupUseCase } from './disable-auto-topup.use-case';
import { DisableSpendingLimitUseCase } from './disable-spending-limit.use-case';
import {
  EnabledResponse,
  CarrierDistributionResponse,
  AutoTopUpResponse,
  CarriersListResponse,
  SpendTrendResponse,
  WalletBalanceResponse,
  BundleAllocationDetailResponse,
  SubscriptionUsageResponse,
  WalletTopUpResponse,
  AllocateBundleResponse,
  BundleSummaryResponse,
  BundleAllocationsListResponse,
  BundleTransactionsListResponse,
  MessageResponse,
  TenantSimsListResponse,
  SpendBreakdownResponse,
  SpendingLimitResponse,
  BundleRatesListResponse,
} from './dto/auth.schema';
import {
  ListAllocationsQueryDto,
  AllocateBundleDto,
  ListTransactionsQueryDto,
  TopUpWalletDto,
  AnalyticsRangeDto,
  ListBundleRatesQueryDto,
  SaveAutoTopUpDto,
  SaveSpendingLimitDto,
  WalletLedgerQueryDto,
  TransactionHistoryQueryDto,
} from './dto/data-bundle.dto';
import { ExportBundleAllocationsUseCase } from './export-bundle-allocations.use-case';
import { ExportBundleRatesUseCase } from './export-bundle-rates.use-case';
import { ExportBundleTransactionsUseCase } from './export-bundle-transactions.use-case';
import { GetAutoTopupUseCase } from './get-auto-topup.use-case';
import { BundleAllocationNotFoundError, GetBundleAllocationUseCase } from './get-bundle-allocation.use-case';
import { GetBundleSummaryUseCase } from './get-bundle-summary.use-case';
import { GetCarrierDistributionUseCase } from './get-carrier-distribution.use-case';
import { GetSpendBreakdownUseCase } from './get-spend-breakdown.use-case';
import { GetSpendTrendUseCase } from './get-spend-trend.use-case';
import { GetSpendingLimitUseCase } from './get-spending-limit.use-case';
import { GetSubscriptionUsageUseCase } from './get-subscription-usage.use-case';
import { Portals, OnResource } from '@shared/access';
import { GetWalletBalanceUseCase } from './get-wallet-balance.use-case';
import { ListBundleAllocationsUseCase } from './list-bundle-allocations.use-case';
import { ListBundleRatesUseCase } from './list-bundle-rates.use-case';
import { ListBundleTransactionsUseCase } from './list-bundle-transactions.use-case';
import { ListCarriersUseCase } from './list-carriers.use-case';
import { ListTransactionHistoryUseCase } from './list-transaction-history.use-case';
import { ListSimsForAllocationUseCase } from '@auth/sims/application/use-cases/list-sims-for-allocation.use-case';
import { SaveAutoTopupUseCase } from './save-auto-topup.use-case';
import { SaveSpendingLimitUseCase } from './save-spending-limit.use-case';
import { TopupWalletUseCase } from './topup-wallet.use-case';
import { OnboardingSettledGuard } from './onboarding-gate';

const LEDGER_DIRECTIONS: WalletLedgerDirection[] = ['debit', 'credit'];

const invalidTokenRules = [on(InvalidAccessTokenError, (e) => new UnauthorizedException(e.message))];

const topUpRules = [...accessTokenRules, on(TopUpAmountOutOfRangeError, (e) => new BadRequestException(e.message))];

const allocateRules = [
  ...accessTokenRules,
  on(AllocationReferenceError, (e) => new BadRequestException({ message: e.message, field: e.field })),
  on(SpendingLimitExceededError, (e) => new ConflictException(e.message)),
  on(PurchaseRefundedError, (e) => new ConflictException(e.message)),
  on(PurchaseInProgressError, (e) => new ConflictException(e.message)),
  // 402: the request was sound and the shared wallet is short, as on usage charges.
  on(InsufficientWalletBalanceError, (e) => new HttpException(e.message, HttpStatus.PAYMENT_REQUIRED)),
];

const allocationDetailRules = [...accessTokenRules, on(BundleAllocationNotFoundError, (e) => new NotFoundException(e.message))];

type ExportedFile = { contentType: string; filename: string; buffer: Uint8Array };

function sendAttachment(res: Response | undefined, file: ExportedFile): StreamableFile {
  (res as any).set({ 'Content-Type': file.contentType, 'Content-Disposition': `attachment; filename="${file.filename}"` });
  return new StreamableFile(file.buffer);
}

function ledgerFilters(query: WalletLedgerQueryDto) {
  return {
    category: query.category as WalletLedgerCategory | undefined,
    direction: query.direction,
    from: query.from ? new Date(query.from) : undefined,
    to: query.to ? new Date(query.to) : undefined,
  };
}

@ApiTags('Data Bundles')
@Portals('tenant')
@OnResource('tenant.bundles')
@Controller('data-bundles')
export class DataBundlesController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(ListCarriersUseCase) private readonly listCarriersUseCase: ListCarriersUseCase,
    @Inject(GetBundleSummaryUseCase) private readonly getBundleSummaryUseCase: GetBundleSummaryUseCase,
    @Inject(GetWalletBalanceUseCase) private readonly getWalletBalanceUseCase: GetWalletBalanceUseCase,
    @Inject(TopupWalletUseCase) private readonly topUpWalletUseCase: TopupWalletUseCase,
    @Inject(GetSpendingLimitUseCase) private readonly getSpendingLimitUseCase: GetSpendingLimitUseCase,
    @Inject(SaveSpendingLimitUseCase) private readonly saveSpendingLimitUseCase: SaveSpendingLimitUseCase,
    @Inject(DisableSpendingLimitUseCase) private readonly disableSpendingLimitUseCase: DisableSpendingLimitUseCase,
    @Inject(GetAutoTopupUseCase) private readonly getAutoTopUpUseCase: GetAutoTopupUseCase,
    @Inject(SaveAutoTopupUseCase) private readonly saveAutoTopUpUseCase: SaveAutoTopupUseCase,
    @Inject(DisableAutoTopupUseCase) private readonly disableAutoTopUpUseCase: DisableAutoTopupUseCase,
    @Inject(ListBundleAllocationsUseCase) private readonly listBundleAllocationsUseCase: ListBundleAllocationsUseCase,
    @Inject(GetBundleAllocationUseCase) private readonly getBundleAllocationUseCase: GetBundleAllocationUseCase,
    @Inject(ExportBundleAllocationsUseCase) private readonly exportBundleAllocationsUseCase: ExportBundleAllocationsUseCase,
    @Inject(AllocateBundleUseCase) private readonly allocateBundleUseCase: AllocateBundleUseCase,
    @Inject(ListSimsForAllocationUseCase) private readonly listSimsForAllocationUseCase: ListSimsForAllocationUseCase,
    @Inject(ListBundleTransactionsUseCase) private readonly listBundleTransactionsUseCase: ListBundleTransactionsUseCase,
    @Inject(ListWalletLedgerUseCase) private readonly listWalletLedgerUseCase: ListWalletLedgerUseCase,
    @Inject(ExportBundleTransactionsUseCase) private readonly exportBundleTransactionsUseCase: ExportBundleTransactionsUseCase,
    @Inject(GetSpendTrendUseCase) private readonly getSpendTrendUseCase: GetSpendTrendUseCase,
    @Inject(GetSpendBreakdownUseCase) private readonly getSpendBreakdownUseCase: GetSpendBreakdownUseCase,
    @Inject(GetCarrierDistributionUseCase) private readonly getCarrierDistributionUseCase: GetCarrierDistributionUseCase,
    @Inject(GetSubscriptionUsageUseCase) private readonly getSubscriptionUsageUseCase: GetSubscriptionUsageUseCase,
    @Inject(ListBundleRatesUseCase) private readonly listBundleRatesUseCase: ListBundleRatesUseCase,
    @Inject(ExportBundleRatesUseCase) private readonly exportBundleRatesUseCase: ExportBundleRatesUseCase,
    @Inject(ListTransactionHistoryUseCase) private readonly listTransactionHistoryUseCase: ListTransactionHistoryUseCase,
  ) {
    super(activityLogService);
  }

  @Get('summary')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get data bundle dashboard summary' })
  @ApiOkResponse({ type: BundleSummaryResponse })
  async getBundleSummary(@Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.getBundleSummaryUseCase.execute(accessToken));
  }

  @Get('wallet/balance')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get wallet balance' })
  @ApiOkResponse({ type: WalletBalanceResponse })
  async getWalletBalance(@Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.getWalletBalanceUseCase.execute(accessToken));
  }

  @Post('wallet/topup')
  @UseGuards(IdempotencyGuard)
  @RequireIdempotency()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Top up wallet via mobile money (stub)' })
  @ApiCreatedResponse({ type: WalletTopUpResponse })
  async topUpWallet(@Body() payload: TopUpWalletDto, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return rethrowAs(() => this.topUpWalletUseCase.execute(accessToken, payload), topUpRules);
  }

  @Get('spending-limit')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get spending limit settings' })
  @ApiOkResponse({ type: SpendingLimitResponse })
  async getSpendingLimit(@Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.getSpendingLimitUseCase.execute(accessToken));
  }

  @Post('spending-limit')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Save spending limit settings' })
  @ApiCreatedResponse({ type: EnabledResponse })
  async saveSpendingLimit(@Body() payload: SaveSpendingLimitDto, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.saveSpendingLimitUseCase.execute(accessToken, payload));
  }

  @Delete('spending-limit')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Disable spending limit' })
  @ApiOkResponse({ type: MessageResponse })
  async disableSpendingLimit(@Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.disableSpendingLimitUseCase.execute(accessToken));
  }

  @Get('auto-topup')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get auto top-up settings' })
  @ApiOkResponse({ type: AutoTopUpResponse })
  async getAutoTopUp(@Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.getAutoTopUpUseCase.execute(accessToken));
  }

  @Post('auto-topup')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Save auto top-up settings' })
  @ApiCreatedResponse({ type: EnabledResponse })
  async saveAutoTopUp(@Body() payload: SaveAutoTopUpDto, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.saveAutoTopUpUseCase.execute(accessToken, payload));
  }

  @Delete('auto-topup')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Disable auto top-up' })
  @ApiOkResponse({ type: MessageResponse })
  async disableAutoTopUp(@Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.disableAutoTopUpUseCase.execute(accessToken));
  }

  @Get('allocations')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List bundle allocations' })
  @ApiOkResponse({ type: BundleAllocationsListResponse })
  async listBundleAllocations(@Query() query: ListAllocationsQueryDto, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.listBundleAllocationsUseCase.execute(accessToken, query));
  }

  @Get('allocations/export')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export bundle allocations' })
  @ApiOkResponse({ description: 'CSV/xlsx export', schema: { type: 'string', format: 'binary' } })
  @ApiProduces('text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  async exportBundleAllocations(@Query() query: ListAllocationsQueryDto, @Headers('authorization') authorization?: string, @Res({ passthrough: true }) res?: Response) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(async () => sendAttachment(res, await this.exportBundleAllocationsUseCase.execute(accessToken, query)));
  }

  @Get('allocations/sims')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List SIMs available for bundle allocation' })
  @ApiOkResponse({ type: TenantSimsListResponse })
  async listSimsForAllocation(@Query('search') search?: string, @Query('carrierId') carrierId?: string, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.listSimsForAllocationUseCase.execute(accessToken, { search, carrierId }));
  }

  @Post('allocations')
  @UseGuards(OnboardingSettledGuard, IdempotencyGuard)
  @RequireIdempotency()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Allocate bundle to SIMs' })
  @ApiCreatedResponse({ type: AllocateBundleResponse })
  async allocateBundle(
    @Body() payload: AllocateBundleDto,
    @Headers('authorization') authorization?: string,
    @Headers('idempotency-key') idempotencyHeader?: string,
  ) {
    const accessToken = bearerToken(authorization);
    return rethrowAs(
      () =>
        this.allocateBundleUseCase.execute(accessToken, {
          ...payload,
          idempotencyKey: payload.idempotencyKey ?? idempotencyHeader?.slice(0, 100),
        }),
      allocateRules,
    );
  }

  @Get('allocations/:id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get bundle allocation detail' })
  @ApiOkResponse({ type: BundleAllocationDetailResponse })
  async getBundleAllocation(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return rethrowAs(() => this.getBundleAllocationUseCase.execute(accessToken, id), allocationDetailRules);
  }

  @Get('ledger')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Wallet ledger',
    description:
      'Every movement on the wallet, newest first. Each line carries the balance after it applied and the rate that was charged at the time, so a later rate change cannot re-price history.',
  })
  @ApiQuery({ name: 'category', required: false, enum: WALLET_LEDGER_CATEGORIES })
  @ApiQuery({ name: 'direction', required: false, enum: LEDGER_DIRECTIONS })
  @ApiQuery({ name: 'from', required: false, description: 'ISO 8601 instant, inclusive' })
  @ApiQuery({ name: 'to', required: false, description: 'ISO 8601 instant, inclusive' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ description: 'Wallet ledger entries' })
  async listWalletLedger(
    @Query() query: WalletLedgerQueryDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() =>
      this.listWalletLedgerUseCase.execute(accessToken, { ...ledgerFilters(query), page: query.page, limit: query.limit }),
    );
  }

  @Get('ledger/export')
  @ApiBearerAuth()
  @ApiOperation({ summary: "Export the caller's wallet ledger as CSV, newest first, at most 10,000 lines" })
  @ApiQuery({ name: 'category', required: false, enum: WALLET_LEDGER_CATEGORIES })
  @ApiQuery({ name: 'direction', required: false, enum: LEDGER_DIRECTIONS })
  @ApiQuery({ name: 'from', required: false, description: 'ISO 8601 instant, inclusive' })
  @ApiQuery({ name: 'to', required: false, description: 'ISO 8601 instant, inclusive' })
  @ApiOkResponse({ description: 'CSV file', schema: { type: 'string', format: 'binary' } })
  @ApiProduces('text/csv')
  async exportWalletLedger(
    @Query() query: WalletLedgerQueryDto,
    @Headers('authorization') authorization?: string,
    @Res({ passthrough: true }) res?: Response,
  ) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(async () => sendAttachment(res, await this.listWalletLedgerUseCase.export(accessToken, ledgerFilters(query))));
  }

  @Get('history')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Transaction history',
    description:
      'Every wallet movement (top-ups, bundle purchases, message charges, refunds) with the balance after it, newest first. A bundle purchase is one line carrying its mobile numbers; bundle attempts that never charged the wallet are listed without a balance.',
  })
  @ApiOkResponse({ description: 'Transaction history lines' })
  async listTransactionHistory(@Query() query: TransactionHistoryQueryDto, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.listTransactionHistoryUseCase.execute(accessToken, query));
  }

  @Get('history/export')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export the transaction history with the same filters, newest first, at most 10,000 lines' })
  @ApiOkResponse({ description: 'CSV/xlsx export', schema: { type: 'string', format: 'binary' } })
  @ApiProduces('text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  async exportTransactionHistory(
    @Query() query: TransactionHistoryQueryDto,
    @Headers('authorization') authorization?: string,
    @Res({ passthrough: true }) res?: Response,
  ) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(async () => sendAttachment(res, await this.listTransactionHistoryUseCase.export(accessToken, query)));
  }

  @Get('transactions')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List bundle transactions' })
  @ApiOkResponse({ type: BundleTransactionsListResponse })
  async listBundleTransactions(@Query() query: ListTransactionsQueryDto, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.listBundleTransactionsUseCase.execute(accessToken, query));
  }

  @Get('transactions/export')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export bundle transactions' })
  @ApiOkResponse({ description: 'CSV/xlsx export', schema: { type: 'string', format: 'binary' } })
  @ApiProduces('text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  async exportBundleTransactions(@Query() query: ListTransactionsQueryDto, @Headers('authorization') authorization?: string, @Res({ passthrough: true }) res?: Response) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(async () => sendAttachment(res, await this.exportBundleTransactionsUseCase.execute(accessToken, query)));
  }

  @Get('analytics/spend-trend')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get spend trend analytics' })
  @ApiOkResponse({ type: SpendTrendResponse })
  async getSpendTrend(@Query() query: AnalyticsRangeDto, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    assertAnalyticsRange(query);
    return this.withAccessToken(() => this.getSpendTrendUseCase.execute(accessToken, query.range ?? '30d', query.startDate, query.endDate));
  }

  @Get('analytics/spend-breakdown')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get spend breakdown analytics' })
  @ApiOkResponse({ type: SpendBreakdownResponse })
  async getSpendBreakdown(@Query() query: AnalyticsRangeDto, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    assertAnalyticsRange(query);
    return this.withAccessToken(() => this.getSpendBreakdownUseCase.execute(accessToken, query.range ?? '30d', query.startDate, query.endDate));
  }

  @Get('analytics/carrier-distribution')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get carrier distribution analytics' })
  @ApiOkResponse({ type: CarrierDistributionResponse })
  async getCarrierDistribution(@Query() query: AnalyticsRangeDto, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    assertAnalyticsRange(query);
    return this.withAccessToken(() => this.getCarrierDistributionUseCase.execute(accessToken, query.range ?? '30d', query.startDate, query.endDate));
  }

  @Get('analytics/subscription-usage')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get subscription usage analytics',
    description: 'Data used per bundle across allocations live at any point in the range (default 30d), like the other analytics charts.',
  })
  @ApiOkResponse({ type: SubscriptionUsageResponse })
  async getSubscriptionUsage(@Query() query: AnalyticsRangeDto, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    assertAnalyticsRange(query);
    return this.withAccessToken(() => this.getSubscriptionUsageUseCase.execute(accessToken, query.range ?? '30d', query.startDate, query.endDate));
  }

  @Get('rates')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List bundle rates' })
  @ApiOkResponse({ type: BundleRatesListResponse })
  async listBundleRates(@Query() query: ListBundleRatesQueryDto, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.listBundleRatesUseCase.execute(accessToken, query));
  }

  @Get('rates/export')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export bundle rates' })
  @ApiOkResponse({ description: 'CSV/xlsx export', schema: { type: 'string', format: 'binary' } })
  @ApiProduces('text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  async exportBundleRates(@Query() query: ListBundleRatesQueryDto, @Headers('authorization') authorization?: string, @Res({ passthrough: true }) res?: Response) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(async () => sendAttachment(res, await this.exportBundleRatesUseCase.execute(accessToken, query)));
  }

  @Get('carriers')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List carriers for data bundles' })
  @ApiOkResponse({ type: CarriersListResponse })
  async listDataBundleCarriers(@Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return rethrowAs(() => this.listCarriersUseCase.execute(accessToken, true), invalidTokenRules);
  }
}
