import { ACCOUNT_SCOPES, type AccountScope } from "@shared/access";
import { IsEmail, IsIn, IsOptional } from "class-validator";

export class ResendVerificationDto {
  @IsEmail()
  email!: string;

  /** The account asked about: tenant, admin, installer or partner. Left out, every account the email has is handled. */
  @IsOptional()
  @IsIn(ACCOUNT_SCOPES)
  portal?: AccountScope;
}
