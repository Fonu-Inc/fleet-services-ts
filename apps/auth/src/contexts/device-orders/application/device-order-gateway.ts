import { AppConfigService } from '@shared/config';
import { PAYMENT_GATEWAY, type PaymentGateway } from '../../payments/payment-gateway.port';
import { StubPaymentGateway } from '../../payments/stub.gateway';

/** The provider device orders charge through: the deployment's own, or the stub when DEVICE_ORDER_PAYMENT_PROVIDER=stub. */
export const DEVICE_ORDER_GATEWAY = Symbol('DEVICE_ORDER_GATEWAY');

export const deviceOrderGatewayProvider = {
  provide: DEVICE_ORDER_GATEWAY,
  inject: [AppConfigService, PAYMENT_GATEWAY, StubPaymentGateway],
  useFactory: (config: AppConfigService, real: PaymentGateway, stub: StubPaymentGateway) =>
    config.payment.deviceOrderProvider === 'stub' ? stub : real,
};
