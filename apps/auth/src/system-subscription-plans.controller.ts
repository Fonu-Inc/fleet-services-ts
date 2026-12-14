import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  BadRequestException,
  Inject,
  Headers,
  Patch,
} from '@nestjs/common';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiOperation,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { SystemSubscriptionPlansResponse } from './dto/auth.schema';
import { GetSystemSubscriptionPlansUseCase } from './get-system-subscription-plans.use-case';
import { Portals, OnResource, Requires } from '@shared/access';
import {
  UpdateSubscriptionPlanPriceUseCase,
  SubscriptionPlanNotFoundError,
  InvalidSubscriptionPlanPriceError,
} from './update-subscription-plan-price.use-case';
import { UpdateSubscriptionPlanPriceDto } from './dto/subscription-plan.dto';
import { UpdatePlanEntitlementsDto } from './dto/update-plan-entitlements.dto';
import {
  InvalidPlanEntitlementsError,
  PlanEntitlementsNotFoundError,
  UpdatePlanEntitlementsUseCase,
} from './update-plan-entitlements.use-case';
import { on, rethrowAs } from '@shared/errors';
import { userNotFoundRules } from './system.shared';

@ApiTags('System')
@Portals('admin')
@OnResource('admin.settings')
@Controller('system')
export class SystemSubscriptionPlansController extends BaseAuthController {
  constructor(
    @Inject(GetSystemSubscriptionPlansUseCase) private readonly getSystemSubscriptionPlansUseCase: GetSystemSubscriptionPlansUseCase,
    @Inject(UpdateSubscriptionPlanPriceUseCase) private readonly updateSubscriptionPlanPriceUseCase: UpdateSubscriptionPlanPriceUseCase,
    @Inject(UpdatePlanEntitlementsUseCase) private readonly updatePlanEntitlementsUseCase: UpdatePlanEntitlementsUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
  ) {
    super(activityLogService);
  }

  @Requires('admin.plans.read')
  @Get('subscription-plans')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get system subscription plans',
    description:
      'Returns the hardcoded subscription plan catalog used by the system admin and super admin tenant onboarding flow.',
  })
  @ApiOkResponse({ type: SystemSubscriptionPlansResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view subscription plans',
  })
  async getSystemSubscriptionPlans(
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getSystemSubscriptionPlansUseCase.execute(accessToken), userNotFoundRules);
  }

  @Requires('admin.plans.manage')
  @Patch('subscription-plans/:id')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update a subscription plan\'s price',
    description:
      'Changes the plan\'s listed monthly and/or yearly-equivalent NGN price. Applies immediately to every subscriber — nothing on the platform yet locks in the price an existing subscriber was sold at.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to change subscription plan pricing' })
  @ApiNotFoundResponse({ description: 'Plan not found' })
  async updateSubscriptionPlanPrice(
    @Param('id') id: string,
    @Body(BodyOrDataPipe) payload: UpdateSubscriptionPlanPriceDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const data = await this.updateSubscriptionPlanPriceUseCase.execute({
        accessToken,
        planId: id,
        monthlyPriceNgn: payload.monthlyPriceNgn,
        yearlyMonthlyEquivalentNgn: payload.yearlyMonthlyEquivalentNgn,
      });
      return { status: true, message: 'success', data };
    }, [
      ...accessTokenRules,
      on(SubscriptionPlanNotFoundError, (e) => new NotFoundException(e.message)),
      on(InvalidSubscriptionPlanPriceError, (e) => new BadRequestException(e.message)),
    ]);
  }

  @Requires('admin.plans.manage')
  @Patch('subscription-plans/:id/entitlements')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a subscription plan entitlements policy' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to change plan entitlements' })
  @ApiBadRequestResponse({ description: 'Invalid quota, feature, allowance, or policy value' })
  @ApiNotFoundResponse({ description: 'Plan or plan entitlements not found' })
  async updateSubscriptionPlanEntitlements(
    @Param('id') id: string,
    @Body(BodyOrDataPipe) payload: UpdatePlanEntitlementsDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const data = await this.updatePlanEntitlementsUseCase.execute({
        accessToken,
        planId: id,
        patch: payload,
      });
      return { status: true, message: 'success', data };
    }, [
      ...accessTokenRules,
      on(PlanEntitlementsNotFoundError, (e) => new NotFoundException(e.message)),
      on(InvalidPlanEntitlementsError, (e) => new BadRequestException(e.message)),
    ]);
  }
}
