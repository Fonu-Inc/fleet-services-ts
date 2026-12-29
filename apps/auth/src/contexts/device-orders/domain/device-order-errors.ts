import { HttpException } from '@nestjs/common';

export type DeviceOrderErrorCode =
  | 'NOT_ENOUGH_STOCK' | 'PRICE_CHANGED' | 'ORDER_IN_PROGRESS' | 'INVALID_ORDER' | 'ORDER_NOT_FOUND'
  | 'ALREADY_WAITING' | 'STOCK_AVAILABLE' | 'REPLACEMENT_UNAVAILABLE' | 'INSTALLATION_STARTED'
  | 'UNIT_ALREADY_SWAPPED' | 'INVALID_REPLACEMENT' | 'ORDERS_ARE_PAY_FIRST' | 'PAYMENT_UNAVAILABLE'
  | 'TRANSFER_NOT_FAILED' | 'TRANSFER_REFUSED' | 'NOTHING_TO_CHOOSE';

const STATUS: Record<DeviceOrderErrorCode, number> = {
  NOT_ENOUGH_STOCK: 409, PRICE_CHANGED: 409, ORDER_IN_PROGRESS: 409, INVALID_ORDER: 422, ORDER_NOT_FOUND: 404,
  ALREADY_WAITING: 409, STOCK_AVAILABLE: 409, REPLACEMENT_UNAVAILABLE: 409, INSTALLATION_STARTED: 409,
  UNIT_ALREADY_SWAPPED: 409, INVALID_REPLACEMENT: 422, ORDERS_ARE_PAY_FIRST: 409, PAYMENT_UNAVAILABLE: 503,
  TRANSFER_NOT_FAILED: 409, TRANSFER_REFUSED: 409, NOTHING_TO_CHOOSE: 409,
};

/** An HTTP error too, so any route it escapes from answers with its code. */
export class DeviceOrderError extends HttpException {
  constructor(readonly code: DeviceOrderErrorCode, message: string, readonly extra: Record<string, unknown> = {}) {
    super({ statusCode: STATUS[code], message, code, ...extra }, STATUS[code]);
  }
}

export function ordersArePayFirst() {
  return new DeviceOrderError('ORDERS_ARE_PAY_FIRST',
    'Customers now pay before any units are set aside, and the platform picks the units once they have paid. Nothing was approved.');
}
