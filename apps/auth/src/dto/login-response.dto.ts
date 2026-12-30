import { applyDecorators } from '@nestjs/common';
import { ApiExtraModels, ApiProperty, ApiResponse, getSchemaPath } from '@nestjs/swagger';
import { StandardApiResponse } from '@shared/openapi';

export class LoginSessionUserSchema {
  @ApiProperty() id!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ example: 'OWNER_OPERATOR' }) role!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ nullable: true }) organizationType!: string | null;
  @ApiProperty({ description: 'Whether a sign-in PIN is set, as on GET /auth/me.' }) hasPin!: boolean;
  @ApiProperty({ nullable: true, description: 'Days the mobile app keeps an idle session, as on GET /auth/me.' })
  mobileSessionIdleDays!: number | null;
}

export class LoginSessionSchema {
  @ApiProperty() accessToken!: string;
  @ApiProperty() refreshToken!: string;
  @ApiProperty({ example: 3600, description: 'Seconds the access token lasts.' }) expiresIn!: number;
  @ApiProperty({ type: LoginSessionUserSchema }) user!: LoginSessionUserSchema;
}

export class LoginSessionResponse extends StandardApiResponse<LoginSessionSchema> {
  @ApiProperty({ type: LoginSessionSchema }) data!: LoginSessionSchema;
}

export class PinChallengeSchema {
  @ApiProperty({ enum: [true] }) pinRequired!: true;
  @ApiProperty({ enum: ['pin', 'set_pin'], description: 'set_pin: no PIN yet, the one sent becomes it.' }) step!: 'pin' | 'set_pin';
  @ApiProperty({ description: 'Send back with the PIN to POST /auth/installer/login/pin. Lasts five minutes and works once.' })
  challengeToken!: string;
}

export class PinChallengeResponse extends StandardApiResponse<PinChallengeSchema> {
  @ApiProperty({ type: PinChallengeSchema }) data!: PinChallengeSchema;
}

export function ApiLoginResponse() {
  return ApiResponse({ status: 201, description: 'Signed in', type: LoginSessionResponse });
}

export const ApiAdminLoginResponse = ApiLoginResponse;

/** The installer sign-in: a session, or, on the app (pinStep: true), the PIN challenge. */
export function ApiInstallerLoginResponse() {
  return applyDecorators(
    ApiExtraModels(LoginSessionResponse, PinChallengeResponse),
    ApiResponse({
      status: 201,
      description: 'Signed in, or pinRequired when the request sent pinStep: true',
      schema: { oneOf: [{ $ref: getSchemaPath(LoginSessionResponse) }, { $ref: getSchemaPath(PinChallengeResponse) }] },
    }),
  );
}
