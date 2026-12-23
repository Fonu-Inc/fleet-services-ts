import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const FOUR_DIGITS = /^\d{4}$/;
const PIN_MESSAGE = 'pin must be exactly 4 digits';

export class SetPinDto {
  @ApiProperty({ example: '1234' })
  @IsString()
  @Matches(FOUR_DIGITS, { message: PIN_MESSAGE })
  pin!: string;
}

export class VerifyPinDto extends SetPinDto {
  @ApiPropertyOptional({ description: 'The saved session\'s refresh token. Ended after five wrong PINs; left out, every session of the account is.' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  refreshToken?: string;
}

export class UnlockPinDto extends SetPinDto {
  @ApiProperty({ description: 'The saved session\'s refresh token.' })
  @IsString()
  @MaxLength(512)
  refreshToken!: string;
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

export class LoginPinDto extends SetPinDto {
  @ApiProperty({ description: 'From POST /auth/installer/login. Lasts five minutes and works once.' })
  @IsString()
  @MaxLength(1024)
  challengeToken!: string;
}
