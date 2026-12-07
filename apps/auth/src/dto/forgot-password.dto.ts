import { PORTALS, type Portal } from "@shared/identity";
import { IsEmail, IsIn, IsOptional } from "class-validator";

export class ForgotPasswordDto {
  @IsEmail()
  identifier!: string;

  /** The app asking. Left out, every account the email has in any app is handled. */
  @IsOptional()
  @IsIn(PORTALS)
  portal?: Portal;
}
