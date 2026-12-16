import { Controller, Get, Headers, Inject, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Portals, OnAnyResource } from '@shared/access';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { bearerToken } from './billing-controller.support';
import { EstimateUsageUseCase } from './estimate-usage.use-case';

/** Senders may lack wallet access, so the price before sending is open to either. */
@ApiTags('Communications Wallet')
@Portals('tenant')
@OnAnyResource('tenant.wallet', 'tenant.messaging')
@Controller('communications-wallet')
export class CommunicationsEstimateController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) protected readonly activityLogService: ActivityLogService,
    @Inject(EstimateUsageUseCase) private readonly estimateUseCase: EstimateUsageUseCase,
  ) {
    super(activityLogService);
  }

  @Get('estimate')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'What sending messages would cost: admin-set rate, plan allowance left and wallet balance' })
  @ApiOkResponse()
  async estimate(
    @Query('channel') channel: string,
    @Query('quantity') quantity: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = bearerToken(authorization);
    return this.withAccessToken(() => this.estimateUseCase.execute(accessToken, channel, quantity));
  }
}
