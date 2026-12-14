import { on, rethrowAs } from '@shared/errors';
import { BadRequestException, Body, Controller, Get, ForbiddenException, Headers, Inject, NotFoundException, Param, Post, Query, UnauthorizedException } from '@nestjs/common';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { GetOnboardingApplicationUseCase } from '@auth/onboarding/application/use-cases/get-onboarding-application.use-case';
import { DEVICE_MODEL_CATALOG_REPOSITORY, type DeviceModelCatalogRepository } from '@auth/device-catalog/domain/device-model-catalog.repository';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { OnResource, Portals, Requires } from '@shared/access';
import { SubmitDeviceProvisioningRequestDto } from './dto/onboarding.dto';
import { ApplicationNotFoundError } from '@auth/onboarding/domain/onboarding-application.support';
import { ensureSystemActor } from './system-authz';
import { DeviceStockWaitlistService } from '@auth/device-stock/application/services/device-stock-waitlist.service';
import { DeviceStockOfferCheckoutService } from '@auth/device-stock/application/services/device-stock-offer-checkout.service';
import { DeviceSetupStockApprovalService } from '@auth/device-stock/application/services/device-setup-stock-approval.service';
import { StockInstallationService } from '@auth/device-stock/application/services/stock-installation.service';
import { Role, normalizeRole } from '@shared/rbac';
import { OnboardingStockHoldService } from '@auth/device-stock/application/services/onboarding-stock-hold.service';
import { ConfirmApplicationPaymentUseCase } from '@auth/onboarding/application/use-cases/pay-for-application.use-cases';

const response = <T>(data: T) => ({ status: true, message: 'success', data });

@Controller()
export class DeviceStockWaitlistController {
  constructor(
    @Inject(DeviceStockWaitlistService) private readonly service: DeviceStockWaitlistService,
    @Inject(StockInstallationService) private readonly installations: StockInstallationService,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(GetOnboardingApplicationUseCase) private readonly applications: GetOnboardingApplicationUseCase,
    @Inject(DEVICE_MODEL_CATALOG_REPOSITORY) private readonly catalog: DeviceModelCatalogRepository,
    @Inject(OnboardingStockHoldService) private readonly holds: OnboardingStockHoldService,
    @Inject(ConfirmApplicationPaymentUseCase) private readonly confirmPayment: ConfirmApplicationPaymentUseCase,
    @Inject(DeviceStockOfferCheckoutService) private readonly offers: DeviceStockOfferCheckoutService,
    @Inject(DeviceSetupStockApprovalService) private readonly approvals: DeviceSetupStockApprovalService,
  ) {}

  private async staff(header: string | undefined) {
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException('Missing authorization');
    try {
      return await ensureSystemActor(header.slice(7), this.tokens, this.users);
    } catch (error) {
      if (error instanceof Error && error.name === 'ForbiddenError') throw new ForbiddenException(error.message);
      throw new UnauthorizedException('Invalid authorization');
    }
  }

  @Portals('public')
  @Get('device-stock/models')
  async models() {
    return response((await this.catalog.findAll()).filter(m => m.status === 'supported').map(m => ({ id: m.id, manufacturer: m.manufacturer, model: m.model })));
  }

  @Portals('admin')
  @OnResource('admin.devices')
  @Get('system/device-stock')
  async stock(@Headers('authorization') auth?: string) {
    await this.staff(auth);
    return response(await this.service.stock());
  }

  @Portals('admin')
  @OnResource('admin.devices')
  @Get('system/device-stock/models')
  async inventoryModels(@Headers('authorization') auth?: string) {
    await this.staff(auth);
    return response(await this.service.modelsInInventory());
  }

  @Portals('admin')
  @OnResource('admin.devices')
  @Get('system/device-stock/holds')
  async unpaidHolds(@Headers('authorization') auth?: string) {
    await this.staff(auth);
    return response(await this.holds.adminHolds());
  }

  @Portals('admin')
  @OnResource('admin.devices')
  @Get('system/device-stock/waitlist')
  async queue(@Headers('authorization') auth?: string) {
    await this.staff(auth);
    return response(await this.service.dashboard());
  }

  @Portals('admin')
  @OnResource('admin.devices')
  @Get('system/device-stock/waitlist/:id')
  async detail(@Param('id') id: string, @Headers('authorization') auth?: string) {
    await this.staff(auth);
    return response(await this.service.detail(id));
  }

  @Portals('admin')
  @OnResource('admin.devices')
  @Post('system/device-stock/waitlist/:id/resend')
  async resend(@Param('id') id: string, @Body('emailId') emailId: unknown, @Headers('authorization') auth?: string) {
    await this.staff(auth);
    await this.service.resend(id, emailId);
    return response(null);
  }

  @Portals('public')
  @Get('device-stock/offers/:id')
  async customer(@Param('id') id: string, @Headers('x-application-token') token?: string) {
    return response(await this.offers.customer(id, token));
  }

  @Portals('public')
  @Post('device-stock/offers/:id/:offerId/checkout')
  async checkout(@Param('id') id: string, @Param('offerId') offerId: string, @Body('amountKobo') amount: unknown, @Headers('x-application-token') token?: string) {
    return response(await this.offers.checkout(id, offerId, token, amount));
  }

  @Portals('public')
  @Post('device-stock/offers/:id/verify')
  async verify(@Param('id') id: string, @Headers('x-application-token') token?: string) {
    return response(await this.offers.verify(id, token));
  }

  @Portals('public')
  @Post('device-stock/offers/:id/opt-out')
  async optOut(@Param('id') id: string, @Headers('x-application-token') token?: string) {
    return response(await this.offers.optOut(id, token));
  }

  private async tenantUser(header: string | undefined) {
    const actor = header?.startsWith('Bearer ') ? this.tokens.resolveAccessToken(header.slice(7)) : null;
    if (!actor?.tenantId || actor.tenantId === SYSTEM_TENANT_ID) throw new UnauthorizedException('Tenant authorization required');
    const user = await this.users.findById(actor.id);
    if (!user || user.tenantId !== actor.tenantId || user.accountStatus !== 'enabled') throw new UnauthorizedException('Tenant authorization required');
    return { tenantId: actor.tenantId, user };
  }

  private async tenant(header: string | undefined) {
    const { tenantId, user } = await this.tenantUser(header);
    if (![Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER].includes(normalizeRole(user.role) as Role)) {
      throw new ForbiddenException('You cannot manage device requests');
    }
    return tenantId;
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Get('device-stock/requests/:id/installations')
  async installationOptions(@Param('id') id: string, @Headers('authorization') auth?: string) {
    return response(await this.installations.options(await this.tenant(auth), id));
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Get('device-stock/requests/:id/installation-slots')
  async installationSlots(@Param('id') id: string, @Query('date') date: string, @Query('offerId') offerId?: string, @Headers('authorization') auth?: string) {
    const offer = typeof offerId === 'string' && offerId && offerId.length <= 64 ? offerId : undefined;
    return response(await this.installations.slots(await this.tenant(auth), id, date, offer));
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Post('device-stock/requests/:id/installations')
  async bookInstallation(@Param('id') id: string, @Body() input: Parameters<StockInstallationService['book']>[2], @Headers('authorization') auth?: string) {
    return response(await this.installations.book(await this.tenant(auth), id, input));
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Get('device-stock/requests/:id/payment-offers')
  async paymentOffers(@Param('id') id: string, @Headers('authorization') auth?: string) {
    return response(await this.offers.tenantPaymentOffers(await this.tenant(auth), id));
  }

  @Portals('tenant')
  @Requires('tenant.devices.read')
  @Post('device-stock/requests/:id/payment-offers/:offerRequestId/open')
  async openOffer(@Param('id') id: string, @Param('offerRequestId') offerRequestId: string, @Headers('authorization') auth?: string) {
    return response(await this.offers.tenantOfferAccess(await this.tenant(auth), id, offerRequestId));
  }

  @Portals('tenant')
  @OnResource('tenant.onboarding')
  @Post('onboarding/devices/provision')
  async provision(@Headers('authorization') auth: string | undefined, @Body() input: SubmitDeviceProvisioningRequestDto) {
    const { tenantId, user } = await this.tenantUser(auth);
    if (!input || !Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 500) throw new BadRequestException('Choose a quantity between 1 and 500');
    const model = (await this.catalog.findAll()).find(m => m.status === 'supported' && m.manufacturer === input.manufacturer && m.model === input.model);
    if (!model) throw new BadRequestException('Select a supported device model');
    return response(await this.approvals.tenantActivationRequest(tenantId, user.email, model.id, input.quantity));
  }

  private async resolveApplication(id: string, token: string | undefined) {
    if (!token) throw new NotFoundException('Application not found');
    return rethrowAs(() => this.applications.resolve(id, token), [
      on(ApplicationNotFoundError, (e) => new NotFoundException(e.message)),
    ]);
  }

  @Portals('public')
  @Get('onboarding/applications/:id/device-stock')
  async application(@Param('id') id: string, @Headers('x-application-token') token?: string) {
    await this.resolveApplication(id, token);
    return response(await this.service.applicationView(id));
  }

  @Portals('public')
  @Post('onboarding/applications/:id/device-stock/join')
  async join(@Param('id') id: string, @Headers('x-application-token') token?: string) {
    return response(await this.service.joinApplication(await this.resolveApplication(id, token)));
  }

  @Portals('public')
  @Get('onboarding/applications/:id/device-stock/holds')
  async applicationHolds(@Param('id') id: string, @Headers('x-application-token') token?: string) {
    await this.resolveApplication(id, token);
    return response(await this.holds.applicantView(id));
  }

  @Portals('public')
  @Get('onboarding/applications/:id/device-stock/shortfall')
  async shortfall(@Param('id') id: string, @Headers('x-application-token') token?: string) {
    return response(await this.holds.shortfallView(await this.resolveApplication(id, token)));
  }

  @Portals('public')
  @Post('onboarding/applications/:id/device-stock/shortfall/resolve')
  async resolveShortfall(@Param('id') id: string, @Body('selections') selections: unknown, @Body('remainder') remainder: unknown, @Headers('x-application-token') token?: string) {
    const application = await this.resolveApplication(id, token);
    const reference = await this.holds.resolve(application, { selections, remainder });
    // Re-entering the paid confirmation advances the application once no choice is left open.
    if (reference) await this.confirmPayment.execute(reference, true);
    return response(await this.holds.shortfallView(application));
  }
}
