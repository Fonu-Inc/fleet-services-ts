import { Body, Controller, Delete, ForbiddenException, Get, Headers, HttpCode, HttpException, Inject, Param, Post, Query, UnauthorizedException } from '@nestjs/common';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { OnResource, Portals, Requires } from '@shared/access';
import { Role, normalizeRole } from '@shared/rbac';
import { ensureSystemActor } from './system-authz';
import { DeviceOrderService, type ChooseInput, type CreateOrderInput } from './contexts/device-orders/application/device-order.service';
import { DeviceOrderWaitlist } from './contexts/device-orders/application/device-order-waitlist';
import { StubPaymentGateway, type StubChargeState } from './contexts/payments/stub.gateway';
import { AppConfigService } from '@shared/config';

const response = <T>(data: T) => ({ status: true, message: 'success', data });
const ORDERING_ROLES = [Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER];
const STUB_STATES: StubChargeState[] = ['not_started', 'in_progress', 'paid', 'failed', 'cancelled'];

@Controller()
export class DeviceOrdersController {
  constructor(
    @Inject(DeviceOrderService) private readonly orders: DeviceOrderService,
    @Inject(DeviceOrderWaitlist) private readonly waitlist: DeviceOrderWaitlist,
    @Inject(StubPaymentGateway) private readonly stub: StubPaymentGateway,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
  ) {}

  private async customer(header: string | undefined) {
    const actor = header?.startsWith('Bearer ') ? this.tokens.resolveAccessToken(header.slice(7)) : null;
    if (!actor?.tenantId || actor.tenantId === SYSTEM_TENANT_ID) throw new UnauthorizedException('Tenant authorization required');
    const user = await this.users.findById(actor.id);
    if (!user || user.tenantId !== actor.tenantId || user.accountStatus !== 'enabled') throw new UnauthorizedException('Tenant authorization required');
    if (!ORDERING_ROLES.includes(normalizeRole(user.role) as Role)) throw new ForbiddenException('You cannot order devices');
    return { tenantId: actor.tenantId, email: user.email };
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Get('device-orders/stock')
  async stock(@Query('pickupLocationId') pickupLocationId: string, @Headers('authorization') auth?: string) {
    const { tenantId } = await this.customer(auth);
    return response(await this.orders.stock(tenantId, pickupLocationId));
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Post('device-orders')
  async create(@Body() body: CreateOrderInput, @Headers('authorization') auth?: string) {
    return response(await this.orders.create(await this.customer(auth), body ?? {} as CreateOrderInput));
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Post('device-orders/waitlist')
  async joinWaitlist(@Body() body: { modelId?: unknown; quantity?: unknown; pickupLocationId?: unknown }, @Headers('authorization') auth?: string) {
    return response(await this.waitlist.join(await this.customer(auth), body ?? {}));
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Get('device-orders/waitlist')
  async waiting(@Headers('authorization') auth?: string) {
    return response(await this.waitlist.list((await this.customer(auth)).tenantId));
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Delete('device-orders/waitlist/:id')
  @HttpCode(204)
  async leaveWaitlist(@Param('id') id: string, @Headers('authorization') auth?: string) {
    await this.waitlist.leave((await this.customer(auth)).tenantId, id);
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Get('device-orders')
  async list(@Query('state') state: string | undefined, @Headers('authorization') auth?: string) {
    return response(await this.orders.list((await this.customer(auth)).tenantId, state));
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Get('device-orders/:id')
  async get(@Param('id') id: string, @Headers('authorization') auth?: string) {
    return response(await this.orders.view(id, (await this.customer(auth)).tenantId));
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Post('device-orders/:id/choose')
  async choose(@Param('id') id: string, @Body() body: ChooseInput, @Headers('authorization') auth?: string) {
    return response(await this.orders.choose((await this.customer(auth)).tenantId, id, body ?? {}));
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Post('device-orders/:id/wait')
  async wait(@Param('id') id: string, @Headers('authorization') auth?: string) {
    return response(await this.waitlist.waitFor((await this.customer(auth)).tenantId, id));
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Delete('device-orders/:id/wait')
  async stopWaiting(@Param('id') id: string, @Headers('authorization') auth?: string) {
    return response(await this.waitlist.stopWaiting((await this.customer(auth)).tenantId, id));
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Post('device-orders/:id/verify')
  async verify(@Param('id') id: string, @Headers('authorization') auth?: string) {
    return response(await this.orders.verify(id, (await this.customer(auth)).tenantId));
  }

  /** Dev only: sets what the stub provider says about a charge, then settles the order as a callback would. */
  @Portals('admin')
  @OnResource('admin.devices')
  @Post('system/support/payment-stub/:reference')
  async stubCharge(@Param('reference') reference: string,
    @Body() body: { state?: StubChargeState; paidKobo?: number; refundOutcome?: 'processed' | 'pending' | 'failed' },
    @Headers('authorization') auth?: string) {
    if (!auth?.startsWith('Bearer ')) throw new UnauthorizedException('Missing authorization');
    await ensureSystemActor(auth.slice(7), this.tokens, this.users).catch(() => { throw new ForbiddenException('Staff only'); });
    if (this.config.payment.deviceOrderProvider !== 'stub') throw new ForbiddenException('The payment stub is off');
    if (body?.state && !STUB_STATES.includes(body.state)) throw new HttpException({ statusCode: 422, message: `state must be one of ${STUB_STATES.join(', ')}` }, 422);
    if (!await this.stub.set(reference, body ?? {})) throw new HttpException({ statusCode: 404, message: 'No stub charge with that reference', code: 'ORDER_NOT_FOUND' }, 404);
    return response(await this.orders.verify(reference));
  }
}
