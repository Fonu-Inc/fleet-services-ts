import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';

export class PhoneSignInDto {
  @ApiProperty({ description: 'An MTN Nigeria number: 0803…, 234803… or +234803…', example: '08031234567' })
  @IsString()
  @MaxLength(32)
  phone!: string;
}

export class PhoneSignInCodeDto extends PhoneSignInDto {
  @ApiProperty({ description: 'The six-digit code from the SMS', example: '123456' })
  @IsString()
  @MaxLength(12)
  code!: string;
}
