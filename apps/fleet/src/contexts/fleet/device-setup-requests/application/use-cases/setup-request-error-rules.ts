import { HttpException } from "@nestjs/common";
import { on } from "@shared/errors";
import { FleetRuleError } from "../../../shared/domain/errors/fleet-rule.error";

/** HTTP errors pass through; any other failure reads as a broken fleet rule. */
export const setupRequestErrorRules = [
  on(HttpException, (error) => error),
  on(Error, (error) => new FleetRuleError(error.message)),
];
