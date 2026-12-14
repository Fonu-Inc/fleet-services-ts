import { Controller, Get, Headers, Inject, Query } from '@nestjs/common';
import { assertAnalyticsRange } from './analytics-range.validation';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { bearerToken } from './billing-controller.support';
import { AnalyticsRangeDto } from './dto/data-bundle.dto';
import { GetCommunicationsRatesUseCase } from './get-communications-rates.use-case';
import {
  GetCommunicationsSpendBreakdownUseCase,
  GetCommunicationsSpendTrendUseCase,
} from './get-communications-spend-analytics.use-case';
import { Portals, OnResource } from '@shared/access';

/**
 * The Communications Wallet screen's own reads: per-channel rates and comms-
 * scoped spend analytics.
 *
 * Balance, top-up, spending limits and auto top-up are NOT duplicated here —
 * they already exist at `/data-bundles/wallet/balance`, `/wallet/topup`,
 * `/spending-limit` and `/auto-topup`, because the platform deliberately runs
 * one wallet for both data bundles and communications usage. This screen
 * reads those same endpoints for balance/top-up/limits, and only the two
 * comms-specific views below are new.
 */
@ApiTags('Communications Wallet')
@Portals('tenant')
@OnResource('tenant.wallet')
@Controller('communications-wallet')
export class CommunicationsWalletController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) protected readonly activityLogService: ActivityLogService,
    @Inject(GetCommunicationsRatesUseCase) private readonly getRatesUseCase: GetCommunicationsRatesUseCase,
    @Inject(GetCommunicationsSpendBreakdownUseCase)
    private readonly getSpendBreakdownUseCase: GetCommunicationsSpendBreakdownUseCase,
    @Inject(GetCommunicationsSpendTrendUseCase)
    private readonly getSpendTrendUseCase: GetCommunicationsSpendTrendUseCase,
  ) {
    super(activityLogService);
  }

  @Get('rates')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Current per-channel communication rates' })
  @ApiOkResponse()
  async rates(@Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.getRatesUseCase.execute(accessToken));
  }

  @Get('spend-trend')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Daily comms spend across the selected window' })
  @ApiOkResponse()
  async spendTrend(@Query() query: AnalyticsRangeDto, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    assertAnalyticsRange(query);
    return this.withAccessToken(() =>
      this.getSpendTrendUseCase.execute(accessToken, query.range ?? '30d', query.startDate, query.endDate),
    );
  }

  @Get('spend-breakdown')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Wallet spend by channel (sms, whatsapp, voice, ai, data_bundle) and its total across the selected window' })
  @ApiOkResponse()
  async spendBreakdown(@Query() query: AnalyticsRangeDto, @Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    assertAnalyticsRange(query);
    return this.withAccessToken(() =>
      this.getSpendBreakdownUseCase.execute(accessToken, query.range ?? '30d', query.startDate, query.endDate),
    );
  }
}
