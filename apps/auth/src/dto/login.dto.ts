import { IsString, MinLength, IsBoolean, IsIn, IsOptional } from "class-validator";

export class LoginDto {
  /** Email address */
  @IsString()
  email!: string;

  /** Account password (min 8 chars) */
  @IsString()
  @MinLength(8)
  password!: string;

  /** Installer app only: which of the email's accounts, `installer` (default) or `partner`. */
  @IsOptional()
  @IsIn(['installer', 'partner'])
  account?: 'installer' | 'partner';

  /** Installer app only: two-factor first, then the PIN, instead of a session. */
  @IsOptional()
  @IsBoolean()
  pinStep?: boolean;
}
