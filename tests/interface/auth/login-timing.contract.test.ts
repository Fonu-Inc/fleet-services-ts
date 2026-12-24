import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const FLOOR_MS = 300;

describe('sign-in answers take the same time', () => {
  let app: INestApplication;
  const saved = { ...process.env };

  beforeAll(async () => {
    Object.assign(process.env, {
      PERSISTENCE_BACKEND: 'in-memory',
      LOGIN_MIN_RESPONSE_MS: String(FLOOR_MS),
      LOGIN_RATE_LIMIT_BURST: '1000',
      IP_BLOCK_ALLOWLIST: '127.0.0.1,::1,::ffff:127.0.0.1',
    });
    vi.resetModules();
    const { register } = await import('prom-client');
    register.clear();
    const { AppModule } = await import('../../../apps/auth/src/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('auth');
    await app.listen(0, '127.0.0.1');
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    process.env = saved;
  });

  const timed = async (path: string, body: object) => {
    const started = Date.now();
    const res = await request(app.getHttpServer()).post(path).send(body);
    return { status: res.status, ms: Date.now() - started };
  };

  it('holds login and reset requests to the floor whatever the outcome', async () => {
    const answers = [
      await timed('/auth/login', { email: 'ghost@unknown.example', password: 'Str0ngPass!' }),
      await timed('/auth/login', { email: 'superadmin@truckmoov.com', password: 'wrong-Pass1!' }),
      await timed('/auth/forgot-password', { identifier: 'ghost@unknown.example' }),
      await timed('/auth/pin/forgot', { email: 'ghost@unknown.example' }),
      await timed('/auth/resend-verification', { email: 'ghost@unknown.example' }),
      await timed('/auth/onboarding/applications/resume', { businessEmail: 'ghost@unknown.example' }),
    ];
    for (const answer of answers) expect(answer.ms).toBeGreaterThanOrEqual(FLOOR_MS - 5);
    expect(answers.map((a) => a.status)).not.toContain(500);
  });
});
