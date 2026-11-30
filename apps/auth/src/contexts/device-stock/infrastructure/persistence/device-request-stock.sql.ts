import { BadRequestException } from '@nestjs/common';
import {
  DEVICE_REQUEST_STOCK_LINE,
  reviewOnboardingStock,
  type DeviceRequestStockInput,
  type OnboardingStockModel,
  type OriginalStockRequest,
} from '@shared/devices';
import { freePlatformStockSql } from './free-platform-stock.sql';

type Executor = { execute(sql: string, params?: unknown[]): Promise<unknown> };

export const activeStockModelsSql = `select m.id "modelId",m.manufacturer,m.model,m.device_type "deviceType",
  m.supported_features features,m.onboarding_use_cases "allowedUseCases",count(d.id)::int available
  from system_device_models m join fleet_devices d on lower(trim(d.manufacturer))=lower(trim(m.manufacturer))
    and lower(trim(d.model))=lower(trim(m.model)) and ${freePlatformStockSql('d')}
  where m.status='supported' group by m.id order by m.manufacturer,m.model,m.id`;

export async function reviewDeviceRequestStock(tx:Executor, systemTenantId:string, input:DeviceRequestStockInput) {
  const [request] = await tx.execute(`
    select id "modelId",manufacturer,model,device_type "deviceType",supported_features features,
      onboarding_use_cases "allowedUseCases",status='supported' supported
    from system_device_models where id=?`,[input.modelId]) as Omit<OriginalStockRequest,'requestId'|'quantity'|'available'|'held'|'useCase'>[];
  if (!request || !request.supported) throw new BadRequestException('Choose a supported device model.');
  const models = await tx.execute(activeStockModelsSql,[systemTenantId]) as OnboardingStockModel[];
  return reviewOnboardingStock([{
    ...request, requestId:DEVICE_REQUEST_STOCK_LINE, quantity:input.quantity, held:0, available:0,useCase:input.useCase,
  }],models,input.selections);
}
