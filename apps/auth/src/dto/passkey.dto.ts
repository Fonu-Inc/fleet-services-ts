import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { StandardApiResponse } from '@shared/openapi';
import { IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { LoginChallengeDto } from './two-factor.dto';

const CREDENTIAL = {
  type: 'object' as const,
  additionalProperties: true,
  description:
    'The browser\'s credential.toJSON(). Read from it, all base64url: id, response.clientDataJSON and response.authenticatorData; response.publicKey when adding; response.signature, and response.userHandle if there is one, when signing in.',
};

export class PasskeyCredentialDto {
  @ApiProperty(CREDENTIAL)
  @IsObject()
  credential!: Record<string, unknown>;
}

export class LoginPasskeyDto extends LoginChallengeDto {
  @ApiProperty(CREDENTIAL)
  @IsObject()
  credential!: Record<string, unknown>;
}

export class StartAddingPasskeyDto {
  @ApiPropertyOptional({ description: 'Needed unless this session began with a password sign-in in the last 10 minutes.' })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  currentPassword?: string;
}

export class PasskeySchema {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Chrome on Mac' }) name!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) lastUsedAt!: string | null;
}

export class AddedPasskeySchema extends PasskeySchema {
  @ApiProperty({ type: [String], description: 'Eight, shown once, when the account had none; otherwise empty. They work for the authenticator too.' })
  recoveryCodes!: string[];
}

export class AddedPasskeyResponse extends StandardApiResponse<AddedPasskeySchema> {
  @ApiProperty({ type: AddedPasskeySchema }) data!: AddedPasskeySchema;
}

export class PasskeyListResponse extends StandardApiResponse<PasskeySchema[]> {
  @ApiProperty({ type: [PasskeySchema] }) data!: PasskeySchema[];
}

export class PasskeyOptionsResponse extends StandardApiResponse<Record<string, unknown>> {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'WebAuthn options as JSON, for PublicKeyCredential.parseCreationOptionsFromJSON. The challenge lasts five minutes and works once.',
  })
  data!: Record<string, unknown>;
}
