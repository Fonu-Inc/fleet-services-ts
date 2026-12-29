import type { Provider } from '@nestjs/common';
import { StubPaymentGateway } from '../payments/stub.gateway';
import { DeviceOrderService } from './application/device-order.service';
import { DeviceOrderFulfilment } from './application/device-order-fulfilment';
import { DeviceOrderSwaps } from './application/device-order-swaps';
import { DeviceOrderWaitlist } from './application/device-order-waitlist';
import { SignupDeviceOrders } from './application/signup-device-orders';
import { deviceOrderGatewayProvider } from './application/device-order-gateway';
import { DeviceOrderRepository } from './infrastructure/device-order.repository';
import { DeviceOrderWorker } from './infrastructure/device-order.worker';

export const deviceOrderProviders: Provider[] = [
  DeviceOrderRepository,
  DeviceOrderService,
  DeviceOrderFulfilment,
  DeviceOrderSwaps,
  DeviceOrderWaitlist,
  SignupDeviceOrders,
  DeviceOrderWorker,
  StubPaymentGateway,
  deviceOrderGatewayProvider,
];
