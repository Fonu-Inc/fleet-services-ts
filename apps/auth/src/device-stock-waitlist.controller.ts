import { BadRequestException, Body, Controller, Get, ForbiddenException, Headers, Inject, NotFoundException, Param, Post, UnauthorizedException } from '@nestjs/common';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { GetOnboardingApplicationUseCase } from '@auth/onboarding/application/use-cases/get-onboarding-application.use-case';
import { DEVICE_MODEL_CATALOG_REPOSITORY, type DeviceModelCatalogRepository } from './device-model-catalog.repository';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { OnResource, Portals } from '@shared/access';
import { SubmitDeviceProvisioningRequestDto } from './dto/onboarding.dto';
import { ApplicationNotFoundError } from '@auth/onboarding/domain/onboarding-application.support';
import { ensureSystemActor } from './system-authz';
import { DeviceStockWaitlistService } from './device-stock-waitlist.service';

const response=<T>(data:T)=>({status:true,message:'success',data});

@Controller()
export class DeviceStockWaitlistController {
  constructor(
    @Inject(DeviceStockWaitlistService) private readonly service:DeviceStockWaitlistService,
    @Inject(TOKEN_SERVICE) private readonly tokens:TokenService,
    @Inject(USER_REPOSITORY) private readonly users:UserRepository,
    @Inject(GetOnboardingApplicationUseCase) private readonly applications:GetOnboardingApplicationUseCase,
    @Inject(DEVICE_MODEL_CATALOG_REPOSITORY) private readonly catalog:DeviceModelCatalogRepository,
  ) {}
  private async staff(header:string|undefined) {
    if(!header?.startsWith('Bearer ')) throw new UnauthorizedException('Missing authorization');
    try { return await ensureSystemActor(header.slice(7),this.tokens,this.users); }
    catch (error) {
      if (error instanceof Error && error.name==='ForbiddenError') throw new ForbiddenException(error.message);
      throw new UnauthorizedException('Invalid authorization');
    }
  }
  @Portals('public')
  @Get('device-stock/models')
  async models() {
    return response((await this.catalog.findAll()).filter(m=>m.status==='supported').map(m=>({id:m.id,manufacturer:m.manufacturer,model:m.model})));
  }
  @Portals('admin')
  @OnResource('admin.devices')
  @Get('system/device-stock')
  async stock(@Headers('authorization') auth?:string) {await this.staff(auth);return response(await this.service.stock());}
  @Portals('admin')
  @OnResource('admin.devices')
  @Get('system/device-stock/models')
  async inventoryModels(@Headers('authorization') auth?:string) {
    await this.staff(auth);
    return response(await this.service.modelsInInventory());
  }
  @Portals('admin')
  @OnResource('admin.devices')
  @Get('system/device-stock/waitlist')
  async queue(@Headers('authorization') auth?:string) {await this.staff(auth);return response(await this.service.dashboard());}
  @Portals('admin')
  @OnResource('admin.devices')
  @Get('system/device-stock/waitlist/:id')
  async detail(@Param('id') id:string,@Headers('authorization') auth?:string) {await this.staff(auth);return response(await this.service.detail(id));}
  @Portals('admin')
  @OnResource('admin.devices')
  @Post('system/device-stock/waitlist/:id/assign')
  async assign(@Param('id') id:string,@Body('deviceIds') deviceIds:unknown,@Headers('authorization') auth?:string) {
    const actor=await this.staff(auth);return response(await this.service.assign(id,deviceIds,actor.id));
  }
  @Portals('admin')
  @OnResource('admin.devices')
  @Post('system/device-stock/waitlist/:id/resend')
  async resend(@Param('id') id:string,@Body('emailId') emailId:unknown,@Headers('authorization') auth?:string) {
    await this.staff(auth); await this.service.resend(id,emailId);return response(null);
  }
  @Portals('public')
  @Get('device-stock/offers/:id')
  async customer(@Param('id') id:string,@Headers('x-application-token') token?:string) { return response(await this.service.customer(id,token)); }
  @Portals('public')
  @Post('device-stock/offers/:id/:offerId/checkout')
  async checkout(@Param('id') id:string,@Param('offerId') offerId:string,@Body('amountKobo') amount:unknown,@Headers('x-application-token') token?:string) {
    return response(await this.service.checkout(id,offerId,token,amount));
  }
  @Portals('public')
  @Post('device-stock/offers/:id/verify')
  async verify(@Param('id') id:string,@Headers('x-application-token') token?:string) {return response(await this.service.verify(id,token));}
  @Portals('public')
  @Post('device-stock/offers/:id/opt-out')
  async optOut(@Param('id') id:string,@Headers('x-application-token') token?:string) {return response(await this.service.optOut(id,token));}
  @Portals('tenant')
  @OnResource('tenant.onboarding')
  @Post('onboarding/devices/provision')
  async provision(@Headers('authorization') auth:string|undefined,@Body() input:SubmitDeviceProvisioningRequestDto) {
    const actor=auth?.startsWith('Bearer ') ? this.tokens.resolveAccessToken(auth.slice(7)) : null;
    if(!actor?.tenantId||actor.tenantId===SYSTEM_TENANT_ID) throw new UnauthorizedException('Tenant authorization required');
    const user=await this.users.findById(actor.id);
    if(!user||user.tenantId!==actor.tenantId||user.accountStatus!=='enabled') throw new UnauthorizedException('Tenant authorization required');
    if(!input||!Number.isInteger(input.quantity)||input.quantity<1||input.quantity>500) throw new BadRequestException('Choose a quantity between 1 and 500');
    const model=(await this.catalog.findAll()).find(m=>m.status==='supported'&&m.manufacturer===input.manufacturer&&m.model===input.model);
    if(!model) throw new BadRequestException('Select a supported device model');
    return response(await this.service.tenantActivationRequest(actor.tenantId,user.email,model.id,input.quantity));
  }
  private async resolveApplication(id:string,token:string|undefined) {
    if(!token) throw new NotFoundException('Application not found');
    try { return await this.applications.resolve(id,token); }
    catch (error) {
      if(error instanceof ApplicationNotFoundError) throw new NotFoundException(error.message);
      throw error;
    }
  }
  @Portals('public')
  @Get('onboarding/applications/:id/device-stock')
  async application(@Param('id') id:string,@Headers('x-application-token') token?:string) {
    await this.resolveApplication(id,token);
    return response(await this.service.applicationView(id));
  }
  @Portals('public')
  @Post('onboarding/applications/:id/device-stock/join')
  async join(@Param('id') id:string,@Headers('x-application-token') token?:string) {
    return response(await this.service.joinApplication(await this.resolveApplication(id,token)));
  }
}
