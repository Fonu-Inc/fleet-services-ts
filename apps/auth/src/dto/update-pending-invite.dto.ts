import { ApiProperty } from "@nestjs/swagger";
import { IsIn } from "class-validator";
import { INVITABLE_ROLES } from "@shared/rbac";

const InvitableRoleValues = INVITABLE_ROLES as readonly string[];

export class UpdatePendingInviteDto {
  @ApiProperty({ enum: InvitableRoleValues, description: "The role the invitee gets when they accept" })
  @IsIn(InvitableRoleValues, { message: `role must be one of: ${InvitableRoleValues.join(", ")}` })
  role!: string;
}
