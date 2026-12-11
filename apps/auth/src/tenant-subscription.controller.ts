import { Body, Controller, ForbiddenException, Get, Headers, Inject, Ip, Param, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { OnResource, Portals } from '@shared/access';
import type { BillingActor } from '@auth/onboarding/domain/ports/billing-audit.port';
import { BillingActorResolver } from './billing-actor';
import { bearerToken, mapBillingErrors } from './billing-controller.support';
import { SubscriptionLifecycleService } from './subscription-lifecycle.service';

@ApiTags('Tenant Billing')
@ApiBearerAuth()
@Portals('tenant')
@OnResource('tenant.bundles')
@Controller('billing')
export class TenantSubscriptionController {
  constructor(
    @Inject(BillingActorResolver) private readonly actors: BillingActorResolver,
    @Inject(SubscriptionLifecycleService) private readonly lifecycle: SubscriptionLifecycleService,
  ) {}

  @Get('auto-renew')
  @ApiOperation({ summary: 'Whether the subscription renews from the wallet when the renewal invoice falls due' })
  autoRenew(@Headers('authorization') authorization?: string) {
    return this.run(authorization, (actor) => this.lifecycle.getAutoRenew(actor.tenantId));
  }

  @Put('auto-renew')
  @ApiOperation({ summary: 'Turn wallet auto-renew on or off' })
  setAutoRenew(@Body('autoRenew') autoRenew: unknown, @Headers('authorization') authorization?: string) {
    return this.run(authorization, (actor) => this.lifecycle.setAutoRenew(actor, autoRenew));
  }

  @Get('price-changes')
  @ApiOperation({ summary: 'Price increases waiting for your acceptance' })
  priceChanges(@Headers('authorization') authorization?: string) {
    return this.run(authorization, (actor) => this.lifecycle.listPriceChanges(actor.tenantId));
  }

  @Post('price-changes/:id/accept')
  @ApiOperation({ summary: 'Accept a price increase by typing your full name as a signature' })
  acceptPriceChange(
    @Param('id') id: string,
    @Body('signerName') signerName: unknown,
    @Ip() ip?: string,
    @Headers('authorization') authorization?: string,
  ) {
    return this.run(authorization, (actor) => this.lifecycle.acceptPriceChange(actor, id, signerName, ip ?? null));
  }

  private run<T>(authorization: string | undefined, work: (actor: BillingActor) => Promise<T>): Promise<T> {
    return mapBillingErrors(async () => {
      const actor = await this.actors.resolve(bearerToken(authorization));
      if (actor.tenantId === SYSTEM_TENANT_ID) throw new ForbiddenException('Staff accounts have no tenant billing');
      return work(actor);
    });
  }
}
