import { ACCOUNT_SCOPES, type AccountScope } from "@shared/access";
import { IsEmail, IsIn, IsOptional } from "class-validator";

export class ForgotPasswordDto {
  @IsEmail()
  identifier!: string;

  /** The account asked about: tenant, admin, installer or partner. Left out, every account the email has is handled. */
  @IsOptional()
  @IsIn(ACCOUNT_SCOPES)
  portal?: AccountScope;
}
