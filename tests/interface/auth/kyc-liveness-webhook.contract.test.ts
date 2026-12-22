import 'reflect-metadata';
import { createHmac } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/** Parsers as main.ts sets them: a result with a photo must arrive whole and keep its signature. */
describe('KYC liveness webhook', () => {
  let app: NestExpressApplication;
  const env = { ...process.env };

  beforeAll(async () => {
    Object.assign(process.env, {
      PERSISTENCE_BACKEND: 'in-memory', SMS_TRANSPORT: 'null',
      QOREID_CLIENT_ID: 'test', QOREID_SECRET: 'test', QOREID_WEBHOOK_SECRET: 'test-hook',
    });
    vi.resetModules();
    const { AppModule } = await import('../../../apps/auth/src/app.module');
    app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication<NestExpressApplication>({ rawBody: true });
    app.useBodyParser('json', { limit: '2mb' });
    app.setGlobalPrefix('auth');
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => { await app?.close(); process.env = env; });

  const send = (raw: string, signature: string) => request(app.getHttpServer()).post('/auth/kyc/liveness/webhooks/qoreid')
    .set('content-type', 'application/json').set('x-verifyme-signature', signature).send(raw);

  it('takes a signed body over 100 KB and refuses it with a wrong signature', async () => {
    const raw = `{ "data": {"customerReference":"fpl_unknown", "photo":"${'x'.repeat(300 * 1024)}"} }`;
    expect((await send(raw, createHmac('sha512', 'test-hook').update(raw).digest('hex'))).status).toBe(200);
    expect((await send(raw, '0'.repeat(128))).status).toBe(403);
  });
});
