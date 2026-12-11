import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { STAFF_ROLES } from '@shared/rbac';
import { IsEmail, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateSystemAdminInviteDto {
  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiPropertyOptional({ enum: STAFF_ROLES, default: 'SYSTEM_ADMIN', description: 'The staff role the invitee joins with' })
  @IsOptional()
  @IsIn([...STAFF_ROLES])
  role?: string;

  @ApiPropertyOptional({ description: 'The invitee\'s full name; they cannot change it when they accept' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  fullName?: string;
}
