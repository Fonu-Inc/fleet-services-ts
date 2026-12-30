import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { DECORATORS } from "@nestjs/swagger";
import { AuthController } from '../../../apps/auth/src/auth.controller';
import { InstallerAuthController } from '../../../apps/auth/src/installer-auth.controller';
import { SystemController } from '../../../apps/auth/src/system.controller';

type Documented = { type?: unknown; schema?: { oneOf?: Array<{ $ref: string }> } };

function responses(prototype: object, name: string): Record<string, Documented> {
  return Reflect.getMetadata(DECORATORS.API_RESPONSE, (prototype as Record<string, object>)[name]) ?? {};
}

describe('Login OpenAPI contract', () => {
  it.each([
    ['AuthController.login', AuthController.prototype, 'login'],
    ['SystemController.systemLogin', SystemController.prototype, 'systemLogin'],
  ])('%s documents a session and nothing else', (_, prototype, name) => {
    expect((responses(prototype, name)['201']?.type as { name?: string })?.name).toBe('LoginSessionResponse');
  });

  it('InstallerAuthController.login documents the session and the PIN challenge', () => {
    const refs = responses(InstallerAuthController.prototype, 'login')['201']?.schema?.oneOf?.map((entry) => entry.$ref) ?? [];

    expect(refs).toEqual(['LoginSessionResponse', 'PinChallengeResponse'].map((schema) => `#/components/schemas/${schema}`));
  });

  it('has no second-factor routes left', () => {
    for (const prototype of [AuthController.prototype, InstallerAuthController.prototype, SystemController.prototype]) {
      expect(Object.getOwnPropertyNames(prototype).filter((name) => /twoFactor|passkey/i.test(name))).toEqual([]);
    }
  });
});
