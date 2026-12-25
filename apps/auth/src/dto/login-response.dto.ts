import { applyDecorators } from '@nestjs/common';
import { ApiExtraModels, ApiProperty, ApiPropertyOptional, ApiResponse, getSchemaPath } from '@nestjs/swagger';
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

export class TwoFactorChallengeSchema {
  @ApiProperty({ enum: [true] }) twoFactorRequired!: true;
  @ApiProperty({ enum: ['code'] }) step!: 'code';
  @ApiProperty({
    description: 'Send back with the code to the same portal\'s two-factor route. Lasts five minutes and works once.',
  })
  challengeToken!: string;
}

export class InstallerCodeChallengeSchema extends TwoFactorChallengeSchema {
  @ApiProperty({ enum: ['passkey', 'authenticator', 'recovery_code'], isArray: true, description: 'What this account can answer with. Never passkey on the app.' })
  methods!: string[];
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: 'Portal only, when methods has passkey: WebAuthn options for PublicKeyCredential.parseRequestOptionsFromJSON. Finish at POST /auth/installer/login/passkey.',
  })
  passkey?: Record<string, unknown>;
}

export class InstallerCodeChallengeResponse extends StandardApiResponse<InstallerCodeChallengeSchema> {
  @ApiProperty({ type: InstallerCodeChallengeSchema }) data!: InstallerCodeChallengeSchema;
}

export class TwoFactorChallengeResponse extends StandardApiResponse<TwoFactorChallengeSchema> {
  @ApiProperty({ type: TwoFactorChallengeSchema }) data!: TwoFactorChallengeSchema;
}

export class PinChallengeSchema {
  @ApiProperty({ enum: [true] }) pinRequired!: true;
  @ApiProperty({ enum: ['pin', 'set_pin'], description: 'set_pin: no PIN yet, the one sent becomes it.' }) step!: 'pin' | 'set_pin';
  @ApiProperty({ description: 'Send back with the PIN to POST /auth/installer/login/pin. Lasts five minutes, or fifteen after an enrolment, and works once.' })
  challengeToken!: string;
  @ApiPropertyOptional({ type: [String], description: 'Only when the code just turned two-factor on. Shown once.' })
  recoveryCodes?: string[];
}

export class PinChallengeResponse extends StandardApiResponse<PinChallengeSchema> {
  @ApiProperty({ type: PinChallengeSchema }) data!: PinChallengeSchema;
}

/** A session, or, for someone who turned two-factor on, the challenge the code step needs. */
export function ApiLoginResponse() {
  return applyDecorators(
    ApiExtraModels(LoginSessionResponse, TwoFactorChallengeResponse),
    ApiResponse({
      status: 201,
      description: 'Signed in, or a code is owed: twoFactorRequired marks the challenge',
      schema: {
        oneOf: [{ $ref: getSchemaPath(LoginSessionResponse) }, { $ref: getSchemaPath(TwoFactorChallengeResponse) }],
      },
    }),
  );
}

export class TwoFactorEnrolmentSchema {
  @ApiProperty({ description: 'Shown once; the authenticator app is set up with it.' }) secret!: string;
  @ApiProperty({ description: 'Render as a QR code.' }) otpauthUri!: string;
}

export class EnrolmentChallengeSchema {
  @ApiProperty({ enum: [true] }) twoFactorRequired!: true;
  @ApiProperty({ enum: ['enrolment'] }) step!: 'enrolment';
  @ApiProperty({ description: 'Send back with the first code to POST /auth/system/login/two-factor.' }) challengeToken!: string;
  @ApiProperty({ type: TwoFactorEnrolmentSchema }) enrolment!: TwoFactorEnrolmentSchema;
}

export class EnrolmentChallengeResponse extends StandardApiResponse<EnrolmentChallengeSchema> {
  @ApiProperty({ type: EnrolmentChallengeSchema }) data!: EnrolmentChallengeSchema;
}

export class EnrolledSessionSchema extends LoginSessionSchema {
  @ApiPropertyOptional({
    type: [String],
    description: 'Present only when the code finished the first enrolment at sign-in. Shown once.',
  })
  recoveryCodes?: string[];
}

export class EnrolledSessionResponse extends StandardApiResponse<EnrolledSessionSchema> {
  @ApiProperty({ type: EnrolledSessionSchema }) data!: EnrolledSessionSchema;
}

/** The admin sign-in: a session, a code challenge, or, once the platform requires it, an enrolment challenge. */
export function ApiAdminLoginResponse() {
  return applyDecorators(
    ApiExtraModels(LoginSessionResponse, TwoFactorChallengeResponse, EnrolmentChallengeResponse),
    ApiResponse({
      status: 201,
      description: 'Signed in, or a code is owed: step is "code", or "enrolment" while the platform requires two-factor',
      schema: {
        oneOf: [
          { $ref: getSchemaPath(LoginSessionResponse) },
          { $ref: getSchemaPath(TwoFactorChallengeResponse) },
          { $ref: getSchemaPath(EnrolmentChallengeResponse) },
        ],
      },
    }),
  );
}

export class OptionalEnrolmentSchema extends EnrolmentChallengeSchema {
  @ApiProperty({ enum: [true], description: 'An offer: POST /auth/installer/login/two-factor/skip turns it down.' }) optional!: true;
  @ApiProperty({ description: 'Send back with the first code to POST /auth/installer/login/two-factor, or to its skip. Lasts fifteen minutes.' })
  declare challengeToken: string;
}

export class OptionalEnrolmentResponse extends StandardApiResponse<OptionalEnrolmentSchema> {
  @ApiProperty({ type: OptionalEnrolmentSchema }) data!: OptionalEnrolmentSchema;
}

/** The installer sign-in: a session, a challenge, or, on the app, an offer to set two-factor up. */
export function ApiInstallerLoginResponse() {
  return applyDecorators(
    ApiExtraModels(LoginSessionResponse, InstallerCodeChallengeResponse, OptionalEnrolmentResponse),
    ApiResponse({
      status: 201,
      description: 'Signed in, or twoFactorRequired: step is "code", or, only with pinStep: true, "enrolment" with optional: true',
      schema: {
        oneOf: [
          { $ref: getSchemaPath(LoginSessionResponse) },
          { $ref: getSchemaPath(InstallerCodeChallengeResponse) },
          { $ref: getSchemaPath(OptionalEnrolmentResponse) },
        ],
      },
    }),
  );
}

/** The installer code step: a session on the portal, the PIN challenge on the app. */
export function ApiInstallerTwoFactorResponse() {
  return applyDecorators(
    ApiExtraModels(LoginSessionResponse, PinChallengeResponse),
    ApiResponse({
      status: 201,
      description: 'Signed in, or pinRequired for a challenge that began with pinStep: true',
      schema: { oneOf: [{ $ref: getSchemaPath(LoginSessionResponse) }, { $ref: getSchemaPath(PinChallengeResponse) }] },
    }),
  );
}
