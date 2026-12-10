import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { STAFF_ROLES } from '@shared/rbac';
import { IsEmail, IsIn, IsOptional } from 'class-validator';

export class CreateSystemAdminInviteDto {
  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiPropertyOptional({ enum: STAFF_ROLES, default: 'SYSTEM_ADMIN', description: 'The staff role the invitee joins with' })
  @IsOptional()
  @IsIn([...STAFF_ROLES])
  role?: string;
}
