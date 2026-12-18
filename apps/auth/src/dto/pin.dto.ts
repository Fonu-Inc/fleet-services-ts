import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const SIX_DIGITS = /^\d{6}$/;
const PIN_MESSAGE = 'pin must be exactly 6 digits';

export class SetPinDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(SIX_DIGITS, { message: PIN_MESSAGE })
  pin!: string;
}

export class VerifyPinDto extends SetPinDto {
  @ApiPropertyOptional({ description: 'The saved session\'s refresh token. Ended after five wrong PINs; left out, every session of the account is.' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  refreshToken?: string;
}

export class ForgotPinDto {
  @ApiProperty({ example: 'driver@example.com' })
  @IsEmail()
  email!: string;
}

export class ResetPinDto extends SetPinDto {
  @ApiProperty({ description: 'From the reset link in the email.' })
  @IsString()
  @MaxLength(256)
  token!: string;
}
