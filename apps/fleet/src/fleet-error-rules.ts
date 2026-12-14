import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { on, type ErrorRule, type ErrorType } from "@shared/errors";
import { DeviceNotFoundError } from "./contexts/fleet/devices";
import { DriverNotFoundError } from "./contexts/fleet/drivers";
import { FleetRuleError } from "./contexts/fleet/shared/domain/errors/fleet-rule.error";
import { VehicleNotFoundError, VehicleQuotaExceededError } from "./contexts/fleet/vehicles";
import { VehicleCapacityError } from "./contexts/fleet/vehicles/domain/vehicle-capacity";
import { InvoiceNotFoundError } from "./contexts/fleet/waybills/application/use-cases/invoice-lifecycle.use-cases";
import { PricingRuleNotFoundError } from "./contexts/fleet/waybills/application/use-cases/pricing-rule.use-cases";
import { WaybillNotFoundError } from "./contexts/fleet/waybills/domain/errors/waybill.errors";
import { FleetQuotaExceededError } from "./quota.service";

const notFound = (error: Error) => new NotFoundException(error.message);
const conflict = (error: Error) => new ConflictException(error.message);

export const fleetUseCaseRules: readonly ErrorRule[] = [
  on(VehicleNotFoundError, notFound),
  on(DriverNotFoundError, notFound),
  on(DeviceNotFoundError, notFound),
  on(WaybillNotFoundError, notFound),
  on(InvoiceNotFoundError, notFound),
  on(PricingRuleNotFoundError, notFound),
  on(FleetRuleError, (error) => new BadRequestException(error.message)),
  on(VehicleQuotaExceededError, conflict),
  on(FleetQuotaExceededError, conflict),
  on(VehicleCapacityError, (error) =>
    new BadRequestException({ statusCode: 400, error: "Bad Request", message: error.message, field: error.field }),
  ),
];

export const notFoundAs = (type: ErrorType<Error>, message: string): ErrorRule[] => [
  on(type, () => new NotFoundException(message)),
];

/** Every failure, HTTP exceptions included, is answered as 400 with its message. */
export const anyErrorAsBadRequest: readonly ErrorRule[] = [on(Error, (error) => new BadRequestException(error.message))];

export function parseUploadedCsv<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    throw new BadRequestException(error instanceof Error ? error.message : "The CSV could not be read");
  }
}
