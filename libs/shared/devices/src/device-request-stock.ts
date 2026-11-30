import { BadRequestException } from '@nestjs/common';
import type { StockSelection } from './stock-alternatives';

export const DEVICE_REQUEST_STOCK_LINE = 'device-request';
/** Advisory lock both apps take before changing stock, since they share one database. */
export const DEVICE_STOCK_TRANSACTION_LOCK = 8246113070039;

export type DeviceRequestStockInput = {
  modelId: string; quantity: number; useCase: string; selections: StockSelection[];
};

export function checkDeviceRequestStockInput(modelId:unknown, quantity:unknown, useCase:unknown) {
  if (typeof modelId !== 'string' || !modelId.trim() || modelId.length > 255 ||
      typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > 500 ||
      typeof useCase !== 'string' || !useCase.trim() || useCase.length > 2000)
    throw new BadRequestException('Choose a device model, a quantity between 1 and 500, and a use case.');
  return {modelId:modelId.trim(),quantity,useCase:useCase.trim()};
}
