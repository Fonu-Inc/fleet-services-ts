import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsEmail, IsEnum, IsOptional, IsString, MaxLength } from "class-validator";
import { Role, INVITABLE_ROLES } from "@shared/rbac";

const InvitableRoleValues = INVITABLE_ROLES as readonly string[];

export class InviteUserDto {
  @IsEmail()
  email!: string;

  @IsEnum(Role, { message: `role must be one of: ${InvitableRoleValues.join(", ")}` })
  role!: string;

  @ApiPropertyOptional({ description: "The invitee's full name; they cannot change it when they accept" })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  fullName?: string;
}
