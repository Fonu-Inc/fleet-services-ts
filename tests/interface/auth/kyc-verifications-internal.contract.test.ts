import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ServiceCaller } from '@shared/identity';

/** Service-to-service only: refusals are 404 and nothing about the caller is echoed. */
describe('Internal KYC verification routes', () => {
  let app: INestApplication;
  const previous = { ...process.env };

  const as = (caller: string) =>
    new ServiceCaller({
      self: caller,
      tokenDir: '/nonexistent',
      devSecret: 'dev-secret',
      legacySecret: '',
    }).headers('auth', {})!;

  beforeAll(async () => {
    Object.assign(process.env, {
      PERSISTENCE_BACKEND: 'in-memory',
      MAIL_TRANSPORT: 'null',
      SMS_TRANSPORT: 'null',
      SERVICE_AUTH_DEV_SECRET: 'dev-secret',
      KYC_ALLOWED_CALLERS: 'fleet-sync',
      QOREID_CLIENT_ID: '',
      QOREID_SECRET: '',
      DOJAH_APP_ID: '',
      DOJAH_SECRET_KEY: '',
    });
    vi.resetModules();
    const { AppModule } = await import('../../../apps/auth/src/app.module');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('auth');
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    process.env = previous;
  });

  async function open(body: Record<string, unknown>, caller = 'fleet-sync') {
    return request(app.getHttpServer())
      .post('/auth/internal/kyc/verifications')
      .set(as(caller))
      .send(body);
  }

  async function stateOnceSettled(id: string): Promise<string> {
    let state = '';
    for (let attempt = 0; attempt < 40 && state !== 'passed'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      const res = await request(app.getHttpServer())
        .get(`/auth/internal/kyc/verifications/${id}`)
        .set(as('fleet-sync'));
      state = res.body.data?.state ?? '';
    }
    return state;
  }

  it('answers an unauthenticated call like an unknown route: 404 and no data', async () => {
    const refused = await request(app.getHttpServer())
      .post('/auth/internal/kyc/verifications')
      .send({ subjectType: 'installer', subjectId: 'installer-1', checks: [] });

    expect(refused.status).toBe(404);
    expect(refused.body).toMatchObject({ statusCode: 404, status: false });
    expect(refused.body.data).toBeUndefined();
  });

  it('answers a service it does not serve exactly like an unauthenticated caller', async () => {
    const anonymous = await request(app.getHttpServer())
      .post('/auth/internal/kyc/verifications')
      .send({ subjectType: 'installer', subjectId: 'installer-1', checks: [] });
    const other = await open(
      { subjectType: 'installer', subjectId: 'installer-1', checks: [] },
      'dispatch',
    );

    expect(other.status).toBe(404);
    expect(other.body).toEqual(anonymous.body);
  });

  it('opens a verification for an allowed caller and reports it', async () => {
    const res = await open({
      subjectType: 'installer',
      subjectId: 'installer-1',
      checks: [],
      idempotencyKey: 'installer-1',
    });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      subjectType: 'installer',
      subjectId: 'installer-1',
      checks: [],
    });
    expect(res.body.data.verificationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it('finishes a verification with nothing to check without waiting for a sweep', async () => {
    const opened = await open({
      subjectType: 'installer',
      subjectId: 'installer-2',
      checks: [],
      idempotencyKey: 'installer-2',
    });
    const id = opened.body.data.verificationId as string;

    let state = '';
    for (let attempt = 0; attempt < 40 && state !== 'passed'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      const res = await request(app.getHttpServer())
        .get(`/auth/internal/kyc/verifications/${id}`)
        .set(as('fleet-sync'));
      expect(res.status).toBe(200);
      state = res.body.data.state;
    }

    expect(state).toBe('passed');
  });

  it('answers a replay with the same verification instead of opening another', async () => {
    const body = {
      subjectType: 'installer',
      subjectId: 'installer-3',
      checks: [],
      idempotencyKey: 'replay-me',
    };

    const first = await open(body);
    const again = await open(body);

    expect(again.body.data.verificationId).toBe(first.body.data.verificationId);
  });

  it('opens a fresh verification without a key once the last one has finished', async () => {
    const body = { subjectType: 'installer', subjectId: 'installer-7', checks: [] };

    const first = await open(body);
    expect(first.status).toBe(201);
    const firstId = first.body.data.verificationId as string;
    expect(await stateOnceSettled(firstId)).toBe('passed');

    const second = await open(body);

    expect(second.status).toBe(201);
    expect(second.body.data.verificationId).not.toBe(firstId);
  });

  it('masks the identifiers it echoes back', async () => {
    const opened = await open({
      subjectType: 'installer',
      subjectId: 'installer-4',
      checks: ['cac_registration'],
      organizationName: 'Arne Logistics Ltd',
      rcNumber: 'RC-1234567',
      idempotencyKey: 'installer-4',
    });
    expect(opened.status).toBe(201);

    const res = await request(app.getHttpServer())
      .get(`/auth/internal/kyc/verifications/${opened.body.data.verificationId}`)
      .set(as('fleet-sync'));

    expect(res.status).toBe(200);
    expect(res.body.data.identifiers.rcNumber).toBe('******4567');
    expect(JSON.stringify(res.body)).not.toContain('RC-1234567');
  });

  it('refuses a check whose inputs were not sent', async () => {
    const res = await open({
      subjectType: 'installer',
      subjectId: 'installer-5',
      checks: ['identity'],
      identificationNumber: '12345678901',
    });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe('identity needs identificationType');
  });

  it('answers an unknown or malformed id like a missing route', async () => {
    for (const id of [
      '00000000-0000-4000-8000-000000000000',
      'not-a-uuid',
    ]) {
      const res = await request(app.getHttpServer())
        .get(`/auth/internal/kyc/verifications/${id}`)
        .set(as('fleet-sync'));

      expect(res.status).toBe(404);
    }
  });

  it('refuses a body that is not a verification', async () => {
    const res = await open({ subjectId: 'installer-6', checks: [] });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe('subjectType is not a verification subject');
  });

  it('answers a malformed body from an outsider like a missing route', async () => {
    const anonymous = await request(app.getHttpServer())
      .post('/auth/internal/kyc/verifications')
      .send({ nonsense: true });
    const unlisted = await open({ nonsense: true }, 'dispatch');

    // The caller is refused before the body is looked at, so the 404 comes first.
    expect(anonymous.status).toBe(404);
    expect(unlisted.status).toBe(404);
    expect(unlisted.body).toEqual(anonymous.body);
  });
});
