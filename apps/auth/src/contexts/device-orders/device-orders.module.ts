import type { Provider } from '@nestjs/common';
import { StubPaymentGateway } from '../payments/stub.gateway';
import { DeviceOrderService } from './application/device-order.service';
import { deviceOrderGatewayProvider } from './application/device-order-gateway';
import { DeviceOrderRepository } from './infrastructure/device-order.repository';
import { DeviceOrderWorker } from './infrastructure/device-order.worker';

export const deviceOrderProviders: Provider[] = [
  DeviceOrderRepository,
  DeviceOrderService,
  DeviceOrderWorker,
  StubPaymentGateway,
  deviceOrderGatewayProvider,
];
