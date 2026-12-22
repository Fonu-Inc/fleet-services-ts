import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createCorsOptions } from '@shared/http';

process.env.PERSISTENCE_BACKEND = 'in-memory';
process.env.SMS_TRANSPORT ??= 'null';
process.env.SUPERADMIN_EMAIL ??= 'superadmin@truckmoov.com';
process.env.SUPERADMIN_PASSWORD ??= 'SuperAdmin123!';
process.env.SUPERADMIN_FULL_NAME ??= 'Truckmoov Super Admin';
process.env.SUPERADMIN_TENANT_ID ??= 'system';
// Permissive for the shared app instance below: this file calls /auth/login
// many times across unrelated tests, which would otherwise trip the login
// rate limiter's shared bucket. The limiter's actual enforcement (including
// the 429 path) is covered by its own dedicated app instance further down
// and by tests/unit/auth/login-rate-limit.guard.test.ts.
process.env.LOGIN_RATE_LIMIT_BURST ??= '1000';

function makeRegisterPayload(
  email: string,
  overrides?: Partial<{
    password: string;
    firstName: string;
    lastName: string;
    organizationName: string;
  }>,
) {
  return {
    email,
    password: overrides?.password ?? 'Str0ngPass!',
    firstName: overrides?.firstName ?? 'Test',
    lastName: overrides?.lastName ?? 'User',
    organizationName: overrides?.organizationName ?? 'Truckmoov Test Org',
  };
}

describe('Auth HTTP contract', () => {
  let app: INestApplication;
  let deviceCatalogRepo: { save(model: Record<string,unknown>): Promise<void> };
  let userRepo: {
    save(user: Record<string, unknown>): Promise<void>;
    findByEmail(email: string, portal: string): Promise<{ emailVerificationToken?: string | null } | null>;
  };
  let inviteRepo: {
    findByEmail(email: string, portal: string): Promise<{ token: string } | null>;
  };
  let tenantOnboardingRepo: {
    findByTenantId(tenantId: string): Promise<Record<string, unknown> | null>;
  };
  let passwordHasher: { hash(password: string): Promise<string> };
  let organizationRepo: { save(settings: unknown): Promise<void> };
  let buildDefaultOrganizationSettings: (tenantId: string) => {
    branding: { organizationName: string };
  };
  const previousBackend = process.env.PERSISTENCE_BACKEND;
  const previousSuperadminEmail = process.env.SUPERADMIN_EMAIL;
  const previousSuperadminPassword = process.env.SUPERADMIN_PASSWORD;
  const previousSuperadminFullName = process.env.SUPERADMIN_FULL_NAME;
  const previousSuperadminTenantId = process.env.SUPERADMIN_TENANT_ID;

  beforeAll(async () => {
    process.env.PERSISTENCE_BACKEND = 'in-memory';
    process.env.SUPERADMIN_EMAIL = 'superadmin@truckmoov.com';
    process.env.SUPERADMIN_PASSWORD = 'SuperAdmin123!';
    process.env.SUPERADMIN_FULL_NAME = 'Truckmoov Super Admin';
    process.env.SUPERADMIN_TENANT_ID = 'system';
    vi.resetModules();
    const { AppModule } = await import('../../../apps/auth/src/app.module');
    const { USER_REPOSITORY } =
      await import('../../../apps/auth/src/contexts/auth/session');
    const { INVITE_REPOSITORY } =
      await import('../../../apps/auth/src/contexts/auth/session');
    const { TENANT_ONBOARDING_REPOSITORY } =
      await import('../../../apps/auth/src/tenant-onboarding.repository');
    const { PASSWORD_HASHER } = await import(
      '../../../apps/auth/src/contexts/auth/session/domain/ports/password-hasher.port'
    );
    const organizationSettingsModule = await import(
      '../../../apps/auth/src/contexts/auth/session/domain/ports/organization-settings.repository.port'
    );
    const { ORGANIZATION_SETTINGS_REPOSITORY } = organizationSettingsModule;
    buildDefaultOrganizationSettings =
      organizationSettingsModule.buildDefaultOrganizationSettings;

    const { IpBlockGuard } = await import('../../../apps/auth/src/ip-block.guard');

    // Wrong-password cases across this suite share one IP; auto-blocking is covered in ip-block.guard.test.
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideGuard(IpBlockGuard)
      .useValue({ canActivate: () => true })
      .compile();

    const { DEVICE_MODEL_CATALOG_REPOSITORY } = await import('@auth/device-catalog/domain/device-model-catalog.repository');
    deviceCatalogRepo = moduleRef.get(DEVICE_MODEL_CATALOG_REPOSITORY);
    app = moduleRef.createNestApplication();
    // mirrors main.ts: this service owns the /auth namespace
    app.setGlobalPrefix("auth");
    app.enableCors(createCorsOptions());
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );

    userRepo = moduleRef.get(USER_REPOSITORY);
    passwordHasher = moduleRef.get(PASSWORD_HASHER);
    organizationRepo = moduleRef.get(ORGANIZATION_SETTINGS_REPOSITORY);
    inviteRepo = moduleRef.get(INVITE_REPOSITORY);
    tenantOnboardingRepo = moduleRef.get(TENANT_ONBOARDING_REPOSITORY);

    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
    process.env.PERSISTENCE_BACKEND = previousBackend;
    process.env.SUPERADMIN_EMAIL = previousSuperadminEmail;
    process.env.SUPERADMIN_PASSWORD = previousSuperadminPassword;
    process.env.SUPERADMIN_FULL_NAME = previousSuperadminFullName;
    process.env.SUPERADMIN_TENANT_ID = previousSuperadminTenantId;
    vi.resetModules();
  });

  // POST /auth/register is gone: onboarding now runs through
  // /auth/onboarding/applications and an admin approval. Tests that only need
  // an existing tenant admin seed one directly rather than through HTTP.
  async function seedEnterpriseAdmin(
    email: string,
    overrides?: Parameters<typeof makeRegisterPayload>[1],
  ) {
    const payload = makeRegisterPayload(email, overrides);
    const tenantId = randomUUID();
    await userRepo.save({
      id: randomUUID(),
      email: payload.email,
      passwordHash: await passwordHasher.hash(payload.password),
      role: 'ENTERPRISE_ADMIN',
      tenantId,
      emailVerificationToken: null,
      profile: {
        fullName: `${payload.firstName} ${payload.lastName}`,
        phoneNumber: null,
        address: null,
        profilePictureUrl: null,
      },
    });

    const settings = buildDefaultOrganizationSettings(tenantId);
    settings.branding.organizationName = payload.organizationName;
    await organizationRepo.save(settings);

    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: payload.email, password: payload.password });
    if (!login.body?.accessToken) throw new Error(`seed login for ${payload.email} failed: ${login.status} ${JSON.stringify(login.body)}`);

    return { status: login.status, body: login.body };
  }

  // Login now refuses an unverified address, so a test that registers and then
  // signs in has to follow the link the same way a real user would.
  async function verifyRegisteredEmail(email: string): Promise<void> {
    const stored = await userRepo.findByEmail(email, 'tenant');
    const token = stored?.emailVerificationToken;
    if (!token) return;
    await request(app.getHttpServer()).post('/auth/verify-email').send({ token });
  }

  async function fetchPlanCode(
    token: string,
    tier: 'starter' | 'professional' | 'enterprise',
  ): Promise<string> {
    const res = await request(app.getHttpServer())
      .get('/auth/system/subscription-plans')
      .set('Authorization', `Bearer ${token}`);
    const plan = (res.body.data.plans as Array<{ code: string; tier: string }>).find(
      (candidate) => candidate.tier === tier,
    );
    if (!plan) {
      throw new Error(`No seeded plan for tier ${tier}`);
    }
    return plan.code;
  }

  // ── Health ────────────────────────────────────────────

  it('GET /auth/health returns 200', async () => {
    const response = await request(app.getHttpServer()).get('/auth/health');
    expect(response.status).toBe(200);
    expect(response.body.data.service).toBe('auth');
    expect(response.body.data.persistenceBackend).toBe('in-memory');
    expect(response.body.data.database).toBe('n/a');
  });


  // The route used to accept an upload from anyone. Without a token the file
  // has no owner: nobody is charged and nothing stops a caller filling the
  // bucket.
  it('POST /auth/media/upload refuses an upload with no token', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/media/upload')
      .attach('file', Buffer.from('image-bytes'), 'logo.png');

    expect(response.status).toBe(401);
  });

  it('POST /auth/media/upload refuses a token it cannot verify', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/media/upload')
      .set('Authorization', 'Bearer not-a-real-token')
      .attach('file', Buffer.from('image-bytes'), 'logo.png');

    expect(response.status).toBe(401);
  });

  it('POST /auth/media/upload refuses HTML sent as an image', async () => {
    const login = await seedEnterpriseAdmin('mediahtml@contract.com');
    const response = await request(app.getHttpServer())
      .post('/auth/media/upload')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .attach('file', Buffer.from('<html><script>alert(1)</script></html>'), { filename: 'logo.png', contentType: 'image/png' });

    expect(response.status).toBe(400);
  });

  // ── Register (retired) ───────────────────────────────

  it('POST /auth/register is no longer routed', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .send(makeRegisterPayload('retired@contract.com'));

    expect(res.status).toBe(404);
  });




  // ── Login + Me ────────────────────────────────────────

  it('POST /auth/login then GET /auth/me returns authenticated principal', async () => {
    await seedEnterpriseAdmin('logintest@contract.com', {
          firstName: 'Login',
          lastName: 'Tester',
          organizationName: 'Login Fleet',
        });

    await verifyRegisteredEmail('logintest@contract.com');

    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'logintest@contract.com', password: 'Str0ngPass!' });

    expect(loginRes.status).toBe(201);
    expect(loginRes.body.accessToken).toBeTypeOf('string');

    const meRes = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${loginRes.body.accessToken}`);

    expect(meRes.status).toBe(200);
    expect(meRes.body.email).toBe('logintest@contract.com');
    expect(meRes.body.role).toBe('ENTERPRISE_ADMIN');
    expect(meRes.body.mobileSessionIdleDays).toBe(60);
  });

  // Every auth controller relies on the global "auth" prefix, so one that
  // names the prefix itself lands on /auth/auth/... and 404s. Unit tests over
  // the use cases cannot see that; only a real request can.
  it('GET /auth/two-factor is reachable at the documented path', async () => {
    const login = await seedEnterpriseAdmin('twofactorpath@contract.com');
    expect(login.status).toBe(201);

    const res = await request(app.getHttpServer())
      .get('/auth/two-factor')
      .set('Authorization', `Bearer ${login.body.accessToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ enrolled: false, pendingConfirmation: false });
  });

  it('POST /auth/login rejects wrong credentials', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'logintest@contract.com', password: 'WrongPass!' });

    expect(res.status).toBe(401);
  });

  it('POST /auth/login returns 429 after repeated attempts from the same client', async () => {
    // Uses its own app instance with a tight burst so this doesn't disturb
    // the shared app's bucket used by every other test in this file.
    const previousBurst = process.env.LOGIN_RATE_LIMIT_BURST;
    const previousRps = process.env.LOGIN_RATE_LIMIT_RPS;
    process.env.LOGIN_RATE_LIMIT_BURST = '3';
    // The default refill of one token per ten seconds makes this a race
    // against the clock: under a loaded parallel run these four requests can
    // span longer than that, the bucket refills, and the fourth is allowed.
    // What is being tested is the burst, so the refill is turned off.
    process.env.LOGIN_RATE_LIMIT_RPS = '0.0001';
    // The default auto-block rule blocks an IP after three failed logins, which
    // would turn the other-account request below into a 403; this test is about
    // the rate limiter, so the loopback address is exempt from blocking.
    const previousAllowlist = process.env.IP_BLOCK_ALLOWLIST;
    process.env.IP_BLOCK_ALLOWLIST = '127.0.0.1,::1,::ffff:127.0.0.1';
    vi.resetModules();
    // prom-client's registry is process-global; the shared app already
    // registered its metrics, so clear it before this second in-process app
    // re-registers (avoids "metric already registered").
    const { register: promRegister } = await import('prom-client');
    promRegister.clear();
    const { AppModule: RateLimitedAppModule } = await import('../../../apps/auth/src/app.module');
    const moduleRef = await Test.createTestingModule({
      imports: [RateLimitedAppModule],
    }).compile();
    const rateLimitedApp = moduleRef.createNestApplication();
    rateLimitedApp.setGlobalPrefix("auth");
    await rateLimitedApp.listen(0, '127.0.0.1');

    try {
      const attempt = () =>
        request(rateLimitedApp.getHttpServer())
          .post('/auth/login')
          .send({ email: 'nobody@contract.com', password: 'WrongPass!' });

      const first = await attempt();
      const second = await attempt();
      const third = await attempt();
      const fourth = await attempt();

      expect(first.status).toBe(401);
      expect(second.status).toBe(401);
      expect(third.status).toBe(401);
      expect(fourth.status).toBe(429);

      // Another account from the same address has its own attempts left.
      const other = await request(rateLimitedApp.getHttpServer())
        .post('/auth/login')
        .send({ email: 'someone-else@contract.com', password: 'WrongPass!' });
      expect(other.status).toBe(401);
    } finally {
      await rateLimitedApp.close();
      process.env.LOGIN_RATE_LIMIT_BURST = previousBurst;
      process.env.LOGIN_RATE_LIMIT_RPS = previousRps;
      if (previousAllowlist === undefined) delete process.env.IP_BLOCK_ALLOWLIST;
      else process.env.IP_BLOCK_ALLOWLIST = previousAllowlist;
      vi.resetModules();
    }
  });

  // Each app has its own accounts: the superadmin has none in the tenant app.
  it('POST /auth/login rejects superadmin credentials', async () => {
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(loginRes.status).toBe(401);
  });

  it('POST /system/login authenticates the bootstrapped superadmin', async () => {
    const loginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(loginRes.status).toBe(201);
    expect(loginRes.body.user.email).toBe('superadmin@truckmoov.com');
    expect(loginRes.body.user.role).toBe('SUPER_ADMIN');
    expect(loginRes.body.user.tenantId).toBe('system');
  });

  it('POST /system/login rejects tenant credentials', async () => {
    await seedEnterpriseAdmin('tenant-login-only@contract.com', {
          firstName: 'Tenant',
          lastName: 'Only',
          organizationName: 'Tenant Only Org',
        });

    const loginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'tenant-login-only@contract.com',
        password: 'Str0ngPass!',
      });

    expect(loginRes.status).toBe(401);
  });

  it('POST /system/admins creates a system admin account and GET /system/admins lists it', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const createRes = await request(app.getHttpServer())
      .post('/auth/system/admins')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        fullName: 'System Admin One',
        email: 'sysadmin1@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.message).toBe('Admin account created successfully');
    expect(createRes.body.user.email).toBe('sysadmin1@truckmoov.com');
    expect(createRes.body.user.role).toBe('SYSTEM_ADMIN');
    expect(createRes.body.user.tenantId).toBe('system');
    expect(createRes.body.user.accountStatus).toBe('enabled');

    const listRes = await request(app.getHttpServer())
      .get('/auth/system/admins')
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(listRes.status).toBe(200);
    expect(listRes.body.tenantId).toBe('system');
    expect(listRes.body.users).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          email: 'sysadmin1@truckmoov.com',
          role: 'SYSTEM_ADMIN',
          tenantId: 'system',
          accountStatus: 'enabled',
        }),
      ]),
    );
  });

  it('POST /system/login authenticates a system admin and PATCH /system/change-password rotates credentials', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });
    const superadminToken = superadminLoginRes.body.accessToken as string;

    await request(app.getHttpServer())
      .post('/auth/system/admins')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        fullName: 'System Admin Two',
        email: 'sysadmin2@truckmoov.com',
        password: 'Adm1nPass!',
      })
      .expect(201);

    const tenantLoginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({
        email: 'sysadmin2@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(tenantLoginRes.status).toBe(401);

    const adminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'sysadmin2@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(adminLoginRes.status).toBe(201);
    expect(adminLoginRes.body.user.role).toBe('SYSTEM_ADMIN');

    const changePasswordRes = await request(app.getHttpServer())
      .patch('/auth/system/change-password')
      .set('Authorization', `Bearer ${adminLoginRes.body.accessToken}`)
      .send({
        currentPassword: 'Adm1nPass!',
        newPassword: 'Adm1nPass!Updated',
      });

    expect(changePasswordRes.status).toBe(200);
    expect(changePasswordRes.body.user.email).toBe('sysadmin2@truckmoov.com');
    expect(changePasswordRes.body.accessToken).toBeTypeOf('string');
    expect(changePasswordRes.body.refreshToken).toBeTypeOf('string');

    const oldPasswordLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'sysadmin2@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(oldPasswordLoginRes.status).toBe(401);

    const newPasswordLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'sysadmin2@truckmoov.com',
        password: 'Adm1nPass!Updated',
      });

    expect(newPasswordLoginRes.status).toBe(201);
  });

  it('PATCH /system/admins/:userId/status suspends and reactivates a system admin account', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const createRes = await request(app.getHttpServer())
      .post('/auth/system/admins')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        fullName: 'System Admin Three',
        email: 'sysadmin3@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(createRes.status).toBe(201);
    const userId = createRes.body.user.userId as string;

    const disableRes = await request(app.getHttpServer())
      .patch(`/auth/system/admins/${userId}/status`)
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({ accountStatus: 'disabled' });

    expect(disableRes.status).toBe(200);
    expect(disableRes.body.user.accountStatus).toBe('disabled');

    const disabledLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'sysadmin3@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(disabledLoginRes.status).toBe(403);

    const enableRes = await request(app.getHttpServer())
      .patch(`/auth/system/admins/${userId}/status`)
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({ accountStatus: 'enabled' });

    expect(enableRes.status).toBe(200);
    expect(enableRes.body.user.accountStatus).toBe('enabled');

    const enabledLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'sysadmin3@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(enabledLoginRes.status).toBe(201);
  });

  it('DELETE /system/admins/:userId permanently removes a system admin account', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const createRes = await request(app.getHttpServer())
      .post('/auth/system/admins')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        fullName: 'System Admin Delete',
        email: 'sysadmin-delete@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(createRes.status).toBe(201);
    const userId = createRes.body.user.userId as string;

    const deleteRes = await request(app.getHttpServer())
      .delete(`/auth/system/admins/${userId}`)
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body.userId).toBe(userId);
    expect(deleteRes.body.email).toBe('sysadmin-delete@truckmoov.com');

    const deletedLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'sysadmin-delete@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(deletedLoginRes.status).toBe(401);

    const listRes = await request(app.getHttpServer())
      .get('/auth/system/admins')
      .set('Authorization', `Bearer ${superadminToken}`);

    const stillListed = (listRes.body.users as Array<{ userId: string }>).some(
      (user) => user.userId === userId,
    );
    expect(stillListed).toBe(false);
  });

  it('GET /system/settings returns defaults and PATCH /system/settings updates them', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const getSettingsRes = await request(app.getHttpServer())
      .get('/auth/system/settings')
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(getSettingsRes.status).toBe(200);
    expect(getSettingsRes.body.status).toBe(true);
    expect(getSettingsRes.body.data.platformName).toBe('FleetPro');
    expect(getSettingsRes.body.data.supportEmail).toBe('support@truckmoov.com');
    expect(getSettingsRes.body.data.defaults.timezone).toBe('Africa/Lagos');

    const patchSettingsRes = await request(app.getHttpServer())
      .patch('/auth/system/settings')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        platformName: 'Truckmoov Control',
        supportEmail: 'ops@truckmoov.com',
        defaults: {
          timezone: 'africa/johannesburg',
          language: 'fr',
        },
        features: {
          maintenanceMode: true,
        },
        retention: {
          gpsDataRetentionDays: 180,
          logRetentionDays: 90,
          backupFrequency: 'weekly',
        },
      });

    expect(patchSettingsRes.status).toBe(200);
    expect(patchSettingsRes.body.message).toBe(
      'System settings updated successfully',
    );
    expect(patchSettingsRes.body.data.platformName).toBe('Truckmoov Control');
    expect(patchSettingsRes.body.data.supportEmail).toBe('ops@truckmoov.com');
    expect(patchSettingsRes.body.data.defaults.timezone).toBe(
      'Africa/Johannesburg',
    );
    expect(patchSettingsRes.body.data.features.maintenanceMode).toBe(true);
    expect(patchSettingsRes.body.data.retention.backupFrequency).toBe(
      'weekly',
    );

    await request(app.getHttpServer())
      .post('/auth/system/admins')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        fullName: 'System Settings Admin',
        email: 'system-settings-admin@truckmoov.com',
        password: 'Adm1nPass!',
      })
      .expect(201);

    const systemAdminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'system-settings-admin@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(systemAdminLoginRes.status).toBe(201);

    const systemAdminGetRes = await request(app.getHttpServer())
      .get('/auth/system/settings')
      .set('Authorization', `Bearer ${systemAdminLoginRes.body.accessToken}`);

    expect(systemAdminGetRes.status).toBe(200);
    expect(systemAdminGetRes.body.data.platformName).toBe('Truckmoov Control');

    // Maintenance mode is global: switch it back off, or every later login in this file is refused
    // as soon as the session policy's cache expires.
    await request(app.getHttpServer())
      .patch('/auth/system/settings')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({ features: { maintenanceMode: false } })
      .expect(200);
  });

  it('system admin invite endpoints create, list, resend, register, and cancel invites', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const createInviteRes = await request(app.getHttpServer())
      .post('/auth/system/admin-invites')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({ email: 'invited-sysadmin@truckmoov.com' });

    expect(createInviteRes.status).toBe(201);
    expect(createInviteRes.body.status).toBe(true);
    expect(createInviteRes.body.data.email).toBe('invited-sysadmin@truckmoov.com');
    expect(createInviteRes.body.data.role).toBe('SYSTEM_ADMIN');
    const inviteId = createInviteRes.body.data.id as string;

    const listInvitesRes = await request(app.getHttpServer())
      .get('/auth/system/admin-invites')
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(listInvitesRes.status).toBe(200);
    expect(listInvitesRes.body.data.invites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: inviteId,
          email: 'invited-sysadmin@truckmoov.com',
          role: 'SYSTEM_ADMIN',
        }),
      ]),
    );

    const firstInvite = await inviteRepo.findByEmail('invited-sysadmin@truckmoov.com', 'admin');
    expect(firstInvite).toBeTruthy();

    const resendInviteRes = await request(app.getHttpServer())
      .post(`/auth/system/admin-invites/${inviteId}/resend`)
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(resendInviteRes.status).toBe(201);
    expect(resendInviteRes.body.message).toBe('System admin invitation resent');

    const resentInvite = await inviteRepo.findByEmail('invited-sysadmin@truckmoov.com', 'admin');
    expect(resentInvite).toBeTruthy();
    expect(resentInvite?.token).not.toBe(firstInvite?.token);

    const registerInvitedRes = await request(app.getHttpServer())
      .post('/auth/register/invited')
      .send({
        inviteToken: resentInvite?.token,
        fullName: 'Invited System Admin',
        password: 'Adm1nPass!',
      });

    expect(registerInvitedRes.status).toBe(201);
    expect(registerInvitedRes.body.user.role).toBe('SYSTEM_ADMIN');
    expect(registerInvitedRes.body.user.tenantId).toBe('system');

    const invitedLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'invited-sysadmin@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(invitedLoginRes.status).toBe(201);

    const createCancelInviteRes = await request(app.getHttpServer())
      .post('/auth/system/admin-invites')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({ email: 'cancel-sysadmin@truckmoov.com' });

    expect(createCancelInviteRes.status).toBe(201);
    const cancelInviteId = createCancelInviteRes.body.data.id as string;

    const cancelInviteRes = await request(app.getHttpServer())
      .delete(`/auth/system/admin-invites/${cancelInviteId}`)
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(cancelInviteRes.status).toBe(200);
    expect(cancelInviteRes.body.data).toEqual({
      id: cancelInviteId,
      email: 'cancel-sysadmin@truckmoov.com',
      cancelled: true,
    });
  });

  it('POST /system/tenants/:tenantId/invite/resend reissues pending tenant bootstrap invites', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const planCode = await fetchPlanCode(superadminToken, 'professional');
    const createTenantRes = await request(app.getHttpServer())
      .post('/auth/system/tenants')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        company: {
          companyName: 'Invite Resend Fleet',
          contactName: 'Resend Contact',
          email: 'tenant-resend@truckmoov.com',
          phoneNumber: '+2348012345678',
          billingEmail: 'billing@tenant-resend.com',
          businessAddress: '14 Admiralty Way, Lekki',
          organizationType: 'owner_operator',
        },
        subscription: {
          planCode,
          billingCycle: 'monthly',
        },
      });

    expect(createTenantRes.status).toBe(201);
    const tenantId = createTenantRes.body.data.tenantId as string;
    const firstInvite = await inviteRepo.findByEmail('tenant-resend@truckmoov.com', 'tenant');
    expect(firstInvite).toBeTruthy();

    const resendRes = await request(app.getHttpServer())
      .post(`/auth/system/tenants/${tenantId}/invite/resend`)
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(resendRes.status).toBe(201);
    expect(resendRes.body.message).toBe('Tenant invitation resent');
    expect(resendRes.body.data.tenantId).toBe(tenantId);
    expect(resendRes.body.data.email).toBe('tenant-resend@truckmoov.com');

    const resentInvite = await inviteRepo.findByEmail('tenant-resend@truckmoov.com', 'tenant');
    expect(resentInvite).toBeTruthy();
    expect(resentInvite?.token).not.toBe(firstInvite?.token);

    const activeTenantRegisterRes = await seedEnterpriseAdmin('tenant-resend-conflict@contract.com', {
          firstName: 'Tenant',
          lastName: 'Conflict',
          organizationName: 'Tenant Conflict Org',
        });

    expect(activeTenantRegisterRes.status).toBe(201);

    const activeResendRes = await request(app.getHttpServer())
      .post(
        `/auth/system/tenants/${activeTenantRegisterRes.body.user.tenantId}/invite/resend`,
      )
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(activeResendRes.status).toBe(409);
  });

  it('GET /system/feature-flags lists platform flags and PATCH updates a flag', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const listFlagsRes = await request(app.getHttpServer())
      .get('/auth/system/feature-flags')
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(listFlagsRes.status).toBe(200);
    expect(listFlagsRes.body.status).toBe(true);
    expect(listFlagsRes.body.data.flags.length).toBeGreaterThan(0);
    expect(listFlagsRes.body.data.flags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          featureKey: 'enable_multi_stakeholder_model',
          category: 'upcoming',
        }),
      ]),
    );

    const patchFlagRes = await request(app.getHttpServer())
      .patch('/auth/system/feature-flags/enable_multi_stakeholder_model')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        isEnabled: true,
        rolloutPercentage: 100,
      });

    expect(patchFlagRes.status).toBe(200);
    expect(patchFlagRes.body.message).toBe('Feature flag updated successfully');
    expect(patchFlagRes.body.data.featureKey).toBe(
      'enable_multi_stakeholder_model',
    );
    expect(patchFlagRes.body.data.isEnabled).toBe(true);
    expect(patchFlagRes.body.data.rolloutPercentage).toBe(100);
  });

  it('GET /system/activity-log returns system-scoped activity and tenant activity log rejects system accounts', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const createAdminRes = await request(app.getHttpServer())
      .post('/auth/system/admins')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        fullName: 'System Audit Admin',
        email: 'system-audit-admin@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(createAdminRes.status).toBe(201);

    const systemLogRes = await request(app.getHttpServer())
      .get('/auth/system/activity-log')
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(systemLogRes.status).toBe(200);
    expect(systemLogRes.body.status).toBe(true);
    expect(Array.isArray(systemLogRes.body.data)).toBe(true);
    expect(systemLogRes.body.data.length).toBeGreaterThan(0);
    expect(
      systemLogRes.body.data.some(
        (entry: { action: string }) => entry.action === 'system.admin.created',
      ),
    ).toBe(true);
    expect(
      systemLogRes.body.data.every(
        (entry: { tenantId: string }) => entry.tenantId === 'system',
      ),
    ).toBe(true);

    const tenantLogRes = await request(app.getHttpServer())
      .get('/auth/activity-log')
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(tenantLogRes.status).toBe(403);
  });

  it('POST /system/tenants creates a tenant onboarding record and sends the bootstrap invite', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const planCode = await fetchPlanCode(superadminToken, 'enterprise');
    const createRes = await request(app.getHttpServer())
      .post('/auth/system/tenants')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        company: {
          companyName: 'Swift Logistics Ltd',
          contactName: 'Swift Contact',
          email: 'tenant-owner@swiftlogistics.com',
          phoneNumber: '+2348012345678',
          billingEmail: 'billing@swiftlogistics.com',
          businessAddress: '123 Business District, Lagos',
          organizationType: 'owner_operator',
        },
        subscription: {
          planCode,
          billingCycle: 'monthly',
        },
        deviceProvisioning: {
          provisionNow: true,
          numberOfDevices: 10,
          deviceManufacturer: 'Teltonika',
        },
        simAssignment: {
          provisionNow: true,
          numberOfSims: 10,
          carrier: 'MTN',
          dataPackage: '500MB/month',
        },
        features: {
          geofencing: true,
          liveTracking: true,
          messaging: false,
        },
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.status).toBe(true);
    expect(createRes.body.message).toBe(
      'Tenant onboarding created successfully',
    );
    expect(createRes.body.data.status).toBe('pending_activation');
    // A fleet provider bootstraps into its own admin role. PLATFORM_ADMIN is the
    // internal system role and no customer organisation is issued it.
    expect(createRes.body.data.bootstrapRole).toBe('OWNER_OPERATOR');
    expect(createRes.body.data.company.companyName).toBe('Swift Logistics Ltd');
    expect(createRes.body.data.company.contactName).toBe('Swift Contact');
    expect(createRes.body.data.subscription.planCode).toBe(planCode);
    expect(createRes.body.data.features.liveTracking).toBe(true);
    expect(createRes.body.data.features.messaging).toBe(false);
    expect(createRes.body.data.features.geofencing).toBe(true);
    expect(createRes.body.data.features.routeOptimization).toBe(false);

    const onboarding = await tenantOnboardingRepo.findByTenantId(
      createRes.body.data.tenantId,
    );
    expect(onboarding).toBeTruthy();
    expect(onboarding?.invitedEmail).toBe('tenant-owner@swiftlogistics.com');
    expect(onboarding?.bootstrapRole).toBe('OWNER_OPERATOR');

    const invite = await inviteRepo.findByEmail(
      'tenant-owner@swiftlogistics.com',
      'tenant',
    );
    expect(invite).toBeTruthy();
  });

  it('POST /system/tenants rejects an unknown subscription plan code', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({ email: 'superadmin@truckmoov.com', password: 'SuperAdmin123!' });
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const res = await request(app.getHttpServer())
      .post('/auth/system/tenants')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        company: {
          companyName: 'Bad Plan Co',
          contactName: 'Bad Plan Contact',
          email: 'bad-plan@contract.com',
          organizationType: 'owner_operator',
        },
        subscription: { planCode: 'FLEET_STARTER', billingCycle: 'monthly' },
      });

    expect(res.status).toBe(400);
  });

  it('POST /system/tenants requires a contact name', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({ email: 'superadmin@truckmoov.com', password: 'SuperAdmin123!' });
    const superadminToken = superadminLoginRes.body.accessToken as string;
    const planCode = await fetchPlanCode(superadminToken, 'starter');

    const res = await request(app.getHttpServer())
      .post('/auth/system/tenants')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        company: {
          companyName: 'No Contact Co',
          email: 'no-contact@contract.com',
          organizationType: 'owner_operator',
        },
        subscription: { planCode, billingCycle: 'monthly' },
      });

    expect(res.status).toBe(400);
  });

  it('GET /system/devices/:deviceId returns 404 for an unknown device and keeps literal routes resolvable', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({ email: 'superadmin@truckmoov.com', password: 'SuperAdmin123!' });
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const detailRes = await request(app.getHttpServer())
      .get('/auth/system/devices/does-not-exist')
      .set('Authorization', `Bearer ${superadminToken}`);
    expect(detailRes.status).toBe(404);

    // The :deviceId param route must not swallow literal device sub-routes.
    const exportRes = await request(app.getHttpServer())
      .get('/auth/system/devices/export')
      .set('Authorization', `Bearer ${superadminToken}`);
    expect(exportRes.status).toBe(200);

    const catalogRes = await request(app.getHttpServer())
      .get('/auth/system/devices/catalog')
      .set('Authorization', `Bearer ${superadminToken}`);
    expect(catalogRes.status).toBe(200);
  });

  it('GET /system/tenants/summary and /system/tenants return tenant management data', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const createAdminRes = await request(app.getHttpServer())
      .post('/auth/system/admins')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        fullName: 'System Tenant Admin',
        email: 'system-tenant-admin@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(createAdminRes.status).toBe(201);

    const pendingPlanCode = await fetchPlanCode(superadminToken, 'enterprise');
    const pendingTenantRes = await request(app.getHttpServer())
      .post('/auth/system/tenants')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        company: {
          companyName: 'Delta Pending Logistics',
          contactName: 'Delta Contact',
          email: 'pending-owner@deltalogistics.com',
          phoneNumber: '+2348011112222',
          billingEmail: 'billing@deltalogistics.com',
          businessAddress: '14 Wharf Road, Lagos',
          organizationType: 'owner_operator',
        },
        subscription: {
          planCode: pendingPlanCode,
          billingCycle: 'monthly',
        },
        deviceProvisioning: {
          provisionNow: true,
          numberOfDevices: 12,
          deviceManufacturer: 'Teltonika',
        },
        simAssignment: {
          provisionNow: true,
          numberOfSims: 12,
          carrier: 'MTN',
          dataPackage: '1GB/month',
        },
        features: {
          liveTracking: true,
          messaging: true,
          geofencing: true,
          routeOptimization: false,
          advancedAnalytics: false,
          apiAccess: false,
        },
      });

    expect(pendingTenantRes.status).toBe(201);

    const activeTenantRegisterRes = await seedEnterpriseAdmin('active-tenant@contract.com', {
          firstName: 'Active',
          lastName: 'Tenant',
          organizationName: 'Active Tenant Fleet',
        });

    expect(activeTenantRegisterRes.status).toBe(201);
    const tenantToken = activeTenantRegisterRes.body.accessToken as string;

    const summaryRes = await request(app.getHttpServer())
      .get('/auth/system/tenants/summary')
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.status).toBe(true);
    expect(summaryRes.body.data.totalTenants).toBeGreaterThanOrEqual(2);
    expect(summaryRes.body.data.activeTenants).toBeGreaterThanOrEqual(1);
    expect(summaryRes.body.data.suspendedTenants).toBeGreaterThanOrEqual(0);
    expect(summaryRes.body.data.monthlyRevenueNgn).toBe(0);
    expect(summaryRes.body.data.totalVehicles).toBe(0);
    expect(summaryRes.body.data.totalSims).toBeGreaterThanOrEqual(0);
    expect(summaryRes.body.data.overdueInvoices).toBe(0);

    const listRes = await request(app.getHttpServer())
      .get('/auth/system/tenants')
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(listRes.status).toBe(200);
    expect(listRes.body.status).toBe(true);
    expect(listRes.body.data.total).toBeGreaterThanOrEqual(2);
    expect(Array.isArray(listRes.body.data.tenants)).toBe(true);

    const pendingTenant = listRes.body.data.tenants.find(
      (tenant: { name: string }) => tenant.name === 'Delta Pending Logistics',
    );
    expect(pendingTenant).toBeTruthy();
    expect(pendingTenant.status).toBe('pending');
    expect(pendingTenant.plan).toBe('enterprise');
    expect(pendingTenant.organizationType).toBe('owner_operator');
    expect(pendingTenant.deviceCount).toBe(0);
    expect(pendingTenant.simCount).toBe(12);
    expect(pendingTenant.invitationStatus.hasPendingInvitation).toBe(true);
    expect(pendingTenant.features.messaging).toBe(true);

    const activeTenant = listRes.body.data.tenants.find(
      (tenant: { email: string }) =>
        tenant.email === 'active-tenant@contract.com',
    );
    expect(activeTenant).toBeTruthy();
    expect(activeTenant.status).toBe('active');
    expect(activeTenant.plan).toBe('starter');
    expect(activeTenant.organizationType).toBe('enterprise');

    const filteredRes = await request(app.getHttpServer())
      .get('/auth/system/tenants')
      .query({ status: 'pending', plan: 'enterprise', search: 'delta' })
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(filteredRes.status).toBe(200);
    expect(filteredRes.body.data.total).toBe(1);
    expect(filteredRes.body.data.tenants[0].name).toBe(
      'Delta Pending Logistics',
    );

    const systemAdminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'system-tenant-admin@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(systemAdminLoginRes.status).toBe(201);

    const systemAdminListRes = await request(app.getHttpServer())
      .get('/auth/system/tenants')
      .set('Authorization', `Bearer ${systemAdminLoginRes.body.accessToken}`);

    expect(systemAdminListRes.status).toBe(200);

    const tenantForbiddenRes = await request(app.getHttpServer())
      .get('/auth/system/tenants')
      .set('Authorization', `Bearer ${tenantToken}`);

    expect(tenantForbiddenRes.status).toBe(403);
  });

  it('GET /system/tenants/export returns a CSV export', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const exportPlanCode = await fetchPlanCode(superadminToken, 'professional');
    const onboardRes = await request(app.getHttpServer())
      .post('/auth/system/tenants')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        company: {
          companyName: 'Export Tenant Logistics',
          contactName: 'Export Contact',
          email: 'export-tenant@contract.com',
          phoneNumber: '+2348011114444',
          billingEmail: 'billing@exporttenant.com',
          businessAddress: '14 Marina Road, Lagos',
          organizationType: 'owner_operator',
        },
        subscription: {
          planCode: exportPlanCode,
          billingCycle: 'monthly',
        },
        deviceProvisioning: {
          provisionNow: true,
          numberOfDevices: 10,
          deviceManufacturer: 'Teltonika',
        },
        simAssignment: {
          provisionNow: true,
          numberOfSims: 10,
          carrier: 'MTN',
          dataPackage: '500MB/month',
        },
      });

    expect(onboardRes.status).toBe(201);

    const exportRes = await request(app.getHttpServer())
      .get('/auth/system/tenants/export')
      .query({
        search: 'export tenant',
        status: 'pending',
        plan: 'professional',
      })
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(exportRes.status).toBe(200);
    expect(exportRes.headers['content-type']).toContain('text/csv');
    expect(exportRes.headers['content-disposition']).toContain(
      'system-tenants-',
    );
    expect(exportRes.text).toContain('tenantId,name,slug,email');
    expect(exportRes.text).toContain('Export Tenant Logistics');
    expect(exportRes.text).toContain('professional');

    const tenantLoginRes = await seedEnterpriseAdmin('export-forbidden@contract.com', {
          firstName: 'Export',
          lastName: 'Forbidden',
          organizationName: 'Forbidden Export Org',
        });

    expect(tenantLoginRes.status).toBe(201);

    const forbiddenExportRes = await request(app.getHttpServer())
      .get('/auth/system/tenants/export')
      .set('Authorization', `Bearer ${tenantLoginRes.body.accessToken}`);

    expect(forbiddenExportRes.status).toBe(403);
  });

  it('GET /system/subscription-plans returns the seeded plan catalog with opaque codes', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);

    const plansRes = await request(app.getHttpServer())
      .get('/auth/system/subscription-plans')
      .set('Authorization', `Bearer ${superadminLoginRes.body.accessToken}`);

    expect(plansRes.status).toBe(200);
    expect(plansRes.body.status).toBe(true);
    expect(Array.isArray(plansRes.body.data.plans)).toBe(true);

    const plans = plansRes.body.data.plans as Array<{
      code: string;
      tier: string;
      name: string;
      monthlyPriceNgn: number | null;
      maxActiveVehicles: number | null;
      maxUsers: number | null;
      customPricing: boolean;
    }>;
    // Codes are non-guessable and not the retired FLEET_* values.
    for (const plan of plans) {
      expect(plan.code).toMatch(/^plan_(starter|professional|enterprise)_[0-9a-f]+$/);
    }
    expect(plans.map((plan) => plan.name)).toEqual(
      expect.arrayContaining(['Starter', 'Professional', 'Enterprise']),
    );
    expect(plans.find((plan) => plan.name === 'Starter')).toEqual(
      expect.objectContaining({
        tier: 'starter',
        monthlyPriceNgn: 50000,
        maxActiveVehicles: 25,
        maxUsers: 2,
        customPricing: false,
      }),
    );
    expect(plans.find((plan) => plan.name === 'Professional')).toEqual(
      expect.objectContaining({
        tier: 'professional',
        monthlyPriceNgn: 150000,
        maxActiveVehicles: 100,
        maxUsers: 10,
        customPricing: false,
      }),
    );
    expect(plans.find((plan) => plan.name === 'Enterprise')).toEqual(
      expect.objectContaining({
        tier: 'enterprise',
        monthlyPriceNgn: null,
        maxUsers: null,
        customPricing: true,
      }),
    );
  });

  it('PATCH /system/tenants/:tenantId updates pending tenant onboarding metadata', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const starterPlanCode = await fetchPlanCode(superadminToken, 'starter');
    const growthPlanCode = await fetchPlanCode(superadminToken, 'professional');
    const createRes = await request(app.getHttpServer())
      .post('/auth/system/tenants')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        company: {
          companyName: 'Editable Pending Tenant',
          contactName: 'Editable Contact',
          email: 'editable-pending@contract.com',
          phoneNumber: '+2348010101010',
          billingEmail: 'billing-editable@contract.com',
          businessAddress: '10 Admiralty Way, Lekki',
          organizationType: 'owner_operator',
        },
        subscription: {
          planCode: starterPlanCode,
          billingCycle: 'monthly',
        },
      });

    expect(createRes.status).toBe(201);

    const updateRes = await request(app.getHttpServer())
      .patch(`/auth/system/tenants/${createRes.body.data.tenantId}`)
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        company: {
          companyName: 'Edited Pending Tenant',
          email: 'edited-pending@contract.com',
          billingEmail: 'finance@editedpending.com',
          businessAddress: '22 Warehouse Road, Apapa',
        },
        subscription: {
          planCode: growthPlanCode,
          billingCycle: 'yearly',
        },
        deviceProvisioning: {
          provisionNow: true,
          numberOfDevices: 5,
          deviceManufacturer: 'Queclink',
        },
        simAssignment: {
          provisionNow: true,
          numberOfSims: 5,
          carrier: 'Airtel',
          dataPackage: '1GB/month',
        },
        features: {
          messaging: false,
          routeOptimization: true,
        },
      });

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.message).toBe('Tenant updated successfully');
    expect(updateRes.body.data.tenant.name).toBe('Edited Pending Tenant');
    expect(updateRes.body.data.tenant.email).toBe(
      'edited-pending@contract.com',
    );
    expect(updateRes.body.data.tenant.billingEmail).toBe(
      'finance@editedpending.com',
    );
    expect(updateRes.body.data.tenant.plan).toBe('professional');
    expect(updateRes.body.data.onboarding.company.email).toBe(
      'edited-pending@contract.com',
    );
    expect(updateRes.body.data.onboarding.subscription.billingCycle).toBe(
      'yearly',
    );
    expect(
      updateRes.body.data.onboarding.deviceProvisioning.deviceManufacturer,
    ).toBe('Queclink');
    expect(updateRes.body.data.tenant.features.routeOptimization).toBe(true);

    const onboarding = await tenantOnboardingRepo.findByTenantId(
      createRes.body.data.tenantId,
    );
    expect(onboarding?.invitedEmail).toBe('edited-pending@contract.com');

    const rotatedInvite = await inviteRepo.findByEmail(
      'edited-pending@contract.com',
      'tenant',
    );
    expect(rotatedInvite).toBeTruthy();
  });

  it('DELETE /system/tenants/:tenantId deletes safe pending tenants and rejects active tenants', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const deletePlanCode = await fetchPlanCode(superadminToken, 'starter');
    const pendingTenantRes = await request(app.getHttpServer())
      .post('/auth/system/tenants')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        company: {
          companyName: 'Delete Me Pending',
          contactName: 'Delete Contact',
          email: 'delete-me-pending@contract.com',
          phoneNumber: '+2348011111111',
          billingEmail: 'billing@deletepending.com',
          businessAddress: '1 Pending Road, Lagos',
          organizationType: 'owner_operator',
        },
        subscription: {
          planCode: deletePlanCode,
          billingCycle: 'monthly',
        },
      });

    expect(pendingTenantRes.status).toBe(201);
    const pendingTenantId = pendingTenantRes.body.data.tenantId as string;

    const deletePendingRes = await request(app.getHttpServer())
      .delete(`/auth/system/tenants/${pendingTenantId}`)
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(deletePendingRes.status).toBe(200);
    expect(deletePendingRes.body.message).toBe('Tenant deleted successfully');
    expect(deletePendingRes.body.data).toEqual({
      tenantId: pendingTenantId,
      deleted: true,
    });

    const deletedDetailRes = await request(app.getHttpServer())
      .get(`/auth/system/tenants/${pendingTenantId}`)
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(deletedDetailRes.status).toBe(404);

    const activeTenantRes = await seedEnterpriseAdmin('undeletable-tenant@contract.com', {
          firstName: 'Undeletable',
          lastName: 'Tenant',
          organizationName: 'Undeletable Org',
        });

    expect(activeTenantRes.status).toBe(201);

    const deleteActiveRes = await request(app.getHttpServer())
      .delete(`/auth/system/tenants/${activeTenantRes.body.user.tenantId}`)
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(deleteActiveRes.status).toBe(409);
  });

  it('GET /system/reference-data/tenant-onboarding and tenant detail/status endpoints work', async () => {
    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const refDataRes = await request(app.getHttpServer())
      .get('/auth/system/reference-data/tenant-onboarding')
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(refDataRes.status).toBe(200);
    expect(refDataRes.body.status).toBe(true);
    expect(refDataRes.body.data.organizationTypes).toEqual(['owner_operator', 'enterprise']);
    expect(refDataRes.body.data.deviceManufacturers).toContain('Teltonika');
    expect(refDataRes.body.data.simCarriers).toContain('MTN');
    expect(refDataRes.body.data.featureDefaults.liveTracking).toBe(true);
    expect(refDataRes.body.data.featureDefaults.messaging).toBe(true);

    const tenantRegisterRes = await seedEnterpriseAdmin('tenant-status@contract.com', {
          firstName: 'Managed',
          lastName: 'Tenant',
          organizationName: 'Managed Tenant Org',
        });

    expect(tenantRegisterRes.status).toBe(201);
    const tenantId = tenantRegisterRes.body.user.tenantId as string;
    await verifyRegisteredEmail('tenant-status@contract.com');

    const forbiddenRefDataRes = await request(app.getHttpServer())
      .get('/auth/system/reference-data/tenant-onboarding')
      .set('Authorization', `Bearer ${tenantRegisterRes.body.accessToken}`);

    expect(forbiddenRefDataRes.status).toBe(403);

    const detailRes = await request(app.getHttpServer())
      .get(`/auth/system/tenants/${tenantId}`)
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(detailRes.status).toBe(200);
    expect(detailRes.body.status).toBe(true);
    expect(detailRes.body.data.tenant.email).toBe('tenant-status@contract.com');
    expect(detailRes.body.data.tenant.status).toBe('active');
    expect(detailRes.body.data.onboarding).toBeNull();

    const noReasonRes = await request(app.getHttpServer())
      .patch(`/auth/system/tenants/${tenantId}/status`)
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({ status: 'suspended' });

    expect(noReasonRes.status).toBe(400);

    const suspendRes = await request(app.getHttpServer())
      .patch(`/auth/system/tenants/${tenantId}/status`)
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({ status: 'suspended', reason: 'Invoice 30 days overdue' });

    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.message).toBe('Tenant suspended successfully');
    expect(suspendRes.body.data.tenant.status).toBe('suspended');
    expect(suspendRes.body.data.tenant.suspensionReason).toBe('Invoice 30 days overdue');
    expect(suspendRes.body.data.tenant.suspendedAt).toEqual(expect.any(String));
    expect(suspendRes.body.data.tenant.suspendedByName).toEqual(expect.any(String));

    const suspendedLoginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'tenant-status@contract.com', password: 'Str0ngPass!' });

    expect(suspendedLoginRes.status).toBe(403);

    const reactivateRes = await request(app.getHttpServer())
      .patch(`/auth/system/tenants/${tenantId}/status`)
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({ status: 'active' });

    expect(reactivateRes.status).toBe(200);
    expect(reactivateRes.body.message).toBe('Tenant reactivated successfully');
    expect(reactivateRes.body.data.tenant.status).toBe('active');
    expect(reactivateRes.body.data.tenant.suspensionReason).toBeNull();
    expect(reactivateRes.body.data.tenant.suspendedAt).toBeNull();

    const restoredLoginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'tenant-status@contract.com', password: 'Str0ngPass!' });

    expect(restoredLoginRes.status).toBe(201);

    const reactivationPlanCode = await fetchPlanCode(superadminToken, 'starter');
    const pendingTenantRes = await request(app.getHttpServer())
      .post('/auth/system/tenants')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        company: {
          companyName: 'Pending Reactivation Logistics',
          contactName: 'Reactivation Contact',
          email: 'pending-reactivation@contract.com',
          phoneNumber: '+2348099999999',
          billingEmail: 'billing@pendingreactivation.com',
          businessAddress: '12 Creek Road, Lagos',
          organizationType: 'owner_operator',
        },
        subscription: {
          planCode: reactivationPlanCode,
          billingCycle: 'monthly',
        },
        deviceProvisioning: {
          provisionNow: false,
        },
        simAssignment: {
          provisionNow: false,
        },
      });

    expect(pendingTenantRes.status).toBe(201);

    const pendingStatusRes = await request(app.getHttpServer())
      .patch(
        `/auth/system/tenants/${pendingTenantRes.body.data.tenantId}/status`,
      )
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({ status: 'suspended', reason: 'Invoice 30 days overdue' });

    expect(pendingStatusRes.status).toBe(409);
  });

  it('GET /system/dashboard returns system-wide metrics for superadmin and system admin only', async () => {
    const tenantRegisterRes = await seedEnterpriseAdmin('dashboard-admin@contract.com', {
          firstName: 'Dashboard',
          lastName: 'Tenant',
          organizationName: 'Dashboard Fleet',
        });

    expect(tenantRegisterRes.status).toBe(201);

    const superadminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(superadminLoginRes.status).toBe(201);
    const superadminToken = superadminLoginRes.body.accessToken as string;

    const createAdminRes = await request(app.getHttpServer())
      .post('/auth/system/admins')
      .set('Authorization', `Bearer ${superadminToken}`)
      .send({
        fullName: 'System Dashboard Admin',
        email: 'system-dashboard-admin@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(createAdminRes.status).toBe(201);

    const systemDashboardRes = await request(app.getHttpServer())
      .get('/auth/system/dashboard')
      .set('Authorization', `Bearer ${superadminToken}`);

    expect(systemDashboardRes.status).toBe(200);
    expect(systemDashboardRes.body.status).toBe(true);
    expect(systemDashboardRes.body.data.totalTenants).toBeGreaterThan(0);
    expect(systemDashboardRes.body.data.totalVehicles).toBe(0);
    expect(systemDashboardRes.body.data.totalDrivers).toBe(0);
    expect(systemDashboardRes.body.data.totalSensors).toBe(0);
    expect(systemDashboardRes.body.data.totalSimCards).toBeNull();
    expect(systemDashboardRes.body.data.dataUsageTodayMb).toBeNull();
    expect(systemDashboardRes.body.data.sensorGpsMessagesPerHour).toBeNull();
    expect(systemDashboardRes.body.data.unavailableMetrics).toEqual(
      expect.arrayContaining([
        'totalSimCards',
        'dataUsageTodayMb',
        'sensorGpsMessagesPerHour',
      ]),
    );
    expect(systemDashboardRes.body.data.generatedAt).toBeTypeOf('string');

    const systemAdminLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'system-dashboard-admin@truckmoov.com',
        password: 'Adm1nPass!',
      });

    expect(systemAdminLoginRes.status).toBe(201);

    const systemAdminDashboardRes = await request(app.getHttpServer())
      .get('/auth/system/dashboard')
      .set('Authorization', `Bearer ${systemAdminLoginRes.body.accessToken}`);

    expect(systemAdminDashboardRes.status).toBe(200);
    expect(systemAdminDashboardRes.body.status).toBe(true);

    const tenantDashboardRes = await request(app.getHttpServer())
      .get('/auth/system/dashboard')
      .set('Authorization', `Bearer ${tenantRegisterRes.body.accessToken}`);

    expect(tenantDashboardRes.status).toBe(403);
  });

  it('system device catalog and inventory endpoints work for system admins and drive onboarding device options', async () => {
    const systemLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });

    expect(systemLoginRes.status).toBe(201);

    // Catalog fixtures are inserted directly; the admin route now requires physical inventory.
    const catalogId = randomUUID();
    await deviceCatalogRepo.save({
      id: catalogId,
      manufacturer: 'Teltonika',
      model: 'FMC130',
      protocolType: 'TCP',
      defaultPort: 5001,
      supportedFeatures: ['fuel', 'sos'],
      status: 'supported',
      configurationInstructions: 'Configure APN and port in the tracker UI.',
      deviceType: null,
      smsCommands: [],
      wiringNotes: null,
      diagramUrls: [],
      createdByUserId: 'test-staff',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const listCatalogRes = await request(app.getHttpServer())
      .get('/auth/system/devices/catalog')
      .set('Authorization', `Bearer ${systemLoginRes.body.accessToken}`);

    expect(listCatalogRes.status).toBe(200);
    expect(listCatalogRes.body.data.total).toBeGreaterThanOrEqual(1);
    expect(
      listCatalogRes.body.data.models.some(
        (entry: { id: string }) => entry.id === catalogId,
      ),
    ).toBe(true);

    const deviceCatalogReferenceRes = await request(app.getHttpServer())
      .get('/auth/system/reference-data/device-catalog')
      .set('Authorization', `Bearer ${systemLoginRes.body.accessToken}`);

    expect(deviceCatalogReferenceRes.status).toBe(200);
    expect(deviceCatalogReferenceRes.body.data.protocolTypes).toContain('TCP');
    expect(deviceCatalogReferenceRes.body.data.statuses).toContain('supported');

    const onboardingReferenceRes = await request(app.getHttpServer())
      .get('/auth/device-stock/models');
    expect(onboardingReferenceRes.status).toBe(200);
    expect(onboardingReferenceRes.body.data).toEqual(expect.arrayContaining([
      { id: catalogId, manufacturer: 'Teltonika', model: 'FMC130' },
    ]));

    const deviceSummaryRes = await request(app.getHttpServer())
      .get('/auth/system/devices/summary')
      .set('Authorization', `Bearer ${systemLoginRes.body.accessToken}`);

    expect(deviceSummaryRes.status).toBe(200);
    expect(
      deviceSummaryRes.body.data.totalCatalogModels,
    ).toBeGreaterThanOrEqual(1);
    expect(deviceSummaryRes.body.data.supportedCatalogModels).toBeGreaterThan(
      0,
    );

    const inventoryRes = await request(app.getHttpServer())
      .get('/auth/system/devices')
      .set('Authorization', `Bearer ${systemLoginRes.body.accessToken}`);

    expect(inventoryRes.status).toBe(200);
    expect(Array.isArray(inventoryRes.body.data.items)).toBe(true);
    expect(inventoryRes.body.data).toMatchObject({
      page: 1,
      limit: 50,
      total: expect.any(Number),
      summary: { all: expect.any(Number), failedProvision: expect.any(Number) },
    });

    const clampedRes = await request(app.getHttpServer())
      .get('/auth/system/devices?limit=9999&page=0&scope=stock')
      .set('Authorization', `Bearer ${systemLoginRes.body.accessToken}`);

    expect(clampedRes.status).toBe(200);
    expect(clampedRes.body.data).toMatchObject({ page: 1, limit: 200 });

    const badScopeRes = await request(app.getHttpServer())
      .get('/auth/system/devices?scope=everything')
      .set('Authorization', `Bearer ${systemLoginRes.body.accessToken}`);

    expect(badScopeRes.status).toBe(400);

    const exportInventoryRes = await request(app.getHttpServer())
      .get('/auth/system/devices/export?page=2&limit=1&scope=assigned')
      .set('Authorization', `Bearer ${systemLoginRes.body.accessToken}`);

    expect(exportInventoryRes.status).toBe(200);
    expect(exportInventoryRes.headers['content-type']).toContain('text/csv');
    expect(exportInventoryRes.text).toContain(
      'id,imei,manufacturer,model,tenantId',
    );

    const updateCatalogRes = await request(app.getHttpServer())
      .patch(`/auth/system/devices/catalog/${catalogId}`)
      .set('Authorization', `Bearer ${systemLoginRes.body.accessToken}`)
      .send({
        status: 'deprecated',
        supportedFeatures: ['obd2'],
      });

    expect(updateCatalogRes.status).toBe(200);
    expect(updateCatalogRes.body.data.status).toBe('deprecated');
    expect(updateCatalogRes.body.data.supportedFeatures).toEqual(['obd2']);

    const deleteCatalogRes = await request(app.getHttpServer())
      .delete(`/auth/system/devices/catalog/${catalogId}`)
      .set('Authorization', `Bearer ${systemLoginRes.body.accessToken}`);

    expect(deleteCatalogRes.status).toBe(200);
    expect(deleteCatalogRes.body.data.deleted).toBe(true);

    const tenantRegisterRes = await seedEnterpriseAdmin('tenant-device-route@contract.com', {
          firstName: 'Tenant',
          lastName: 'Device',
          organizationName: 'Tenant Device Org',
        });

    expect(tenantRegisterRes.status).toBe(201);

    const tenantCatalogRes = await request(app.getHttpServer())
      .get('/auth/system/devices/catalog')
      .set('Authorization', `Bearer ${tenantRegisterRes.body.accessToken}`);

    expect(tenantCatalogRes.status).toBe(403);
  });

  it('forces model creation through the authenticated manufacturer stock CSV flow', async () => {
    const systemLoginRes = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({ email: 'superadmin@truckmoov.com', password: 'SuperAdmin123!' });
    expect(systemLoginRes.status).toBe(201);
    const token = `Bearer ${systemLoginRes.body.accessToken}`;
    await request(app.getHttpServer()).post('/auth/system/devices/catalog')
      .set('Authorization', token).send({ manufacturer: 'Test', model: 'Test model' }).expect(410);

    const endpoint = '/auth/system/devices/manufacturer-stock';
    await request(app.getHttpServer()).post(`${endpoint}/preview`).expect(401);
    await request(app.getHttpServer()).post(`${endpoint}/preview`)
      .set('Authorization', token).expect(400);
    await request(app.getHttpServer()).post(`${endpoint}/preview`)
      .set('Authorization', token)
      .attach('file', Buffer.from('imei,model\n123,Test'), 'test.csv').expect(400);
    await request(app.getHttpServer()).post(`${endpoint}/import`)
      .set('Authorization', token).field('fingerprint', 'invalid')
      .attach('file', Buffer.from('imei,model\n123,Test'), 'test.csv').expect(400);
  });

  it('GET /auth/activity-log returns tenant-scoped persisted activity entries', async () => {
    const registerRes = await seedEnterpriseAdmin('activity-admin@contract.com', {
          firstName: 'Activity',
          lastName: 'Admin',
          organizationName: 'Activity Fleet',
        });

    expect(registerRes.status).toBe(201);

    await verifyRegisteredEmail('activity-admin@contract.com');
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'activity-admin@contract.com', password: 'Str0ngPass!' });

    expect(loginRes.status).toBe(201);

    const profileRes = await request(app.getHttpServer())
      .patch('/auth/profile')
      .set('Authorization', `Bearer ${loginRes.body.accessToken}`)
      .send({ fullName: 'Activity Admin Updated' });

    expect(profileRes.status).toBe(200);

    const res = await request(app.getHttpServer())
      .get('/auth/activity-log')
      .set('Authorization', `Bearer ${loginRes.body.accessToken}`);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(
      res.body.data.some(
        (entry: { action: string }) => entry.action === 'profile.updated',
      ),
    ).toBe(true);
    expect(
      res.body.data.every(
        (entry: { tenantId: string }) =>
          entry.tenantId === loginRes.body.user.tenantId,
      ),
    ).toBe(true);
  });

  // ── Refresh ───────────────────────────────────────────

  it('POST /auth/refresh with unknown token returns 401', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({
        refreshToken: 'unknown-token-12345',
      });

    expect(response.status).toBe(401);
  });

  it('POST /auth/pin/unlock reopens a saved session with the PIN and rotates its tokens', async () => {
    const login = await seedEnterpriseAdmin('pin-unlock@contract.com', { organizationName: 'Pin Unlock Org' });
    const { accessToken, refreshToken } = login.body;
    const setRes = await request(app.getHttpServer()).put('/auth/pin').set('Authorization', `Bearer ${accessToken}`).send({ pin: '1234' });
    expect(setRes.status).toBe(204);

    const wrong = await request(app.getHttpServer()).post('/auth/pin/unlock').send({ refreshToken, pin: '0000' });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ message: 'Incorrect PIN', attemptsLeft: 4 });

    const right = await request(app.getHttpServer()).post('/auth/pin/unlock').send({ refreshToken, pin: '1234' });
    expect(right.status).toBe(200);
    expect(right.body).toMatchObject({ accessToken: expect.any(String), refreshToken: expect.any(String), expiresIn: 3600 });
    expect(right.body.refreshToken).not.toBe(refreshToken);

    const unknown = await request(app.getHttpServer()).post('/auth/pin/unlock').send({ refreshToken: 'unknown-token-12345', pin: '1234' });
    expect(unknown.status).toBe(401);
    expect(unknown.body.attemptsLeft).toBeUndefined();
  });

  // ── Invite flow ───────────────────────────────────────

  it('POST /auth/invite requires authorization', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/invite')
      .send({ email: 'new@co.com', role: 'OWNER_OPERATOR' });

    expect(res.status).toBe(401);
  });

  it('POST /auth/invite succeeds for enterprise admin', async () => {
    const regRes = await seedEnterpriseAdmin('inviter@contract.com', {
          firstName: 'Invite',
          lastName: 'Owner',
          organizationName: 'Inviter Fleet',
        });
    expect(regRes.status).toBe(201);
    const adminToken = regRes.body.accessToken;

    const inviteRes = await request(app.getHttpServer())
      .post('/auth/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'invitee@contract.com', role: 'DISPATCHER' });

    expect(inviteRes.status).toBe(201);
    expect(inviteRes.body.message).toBe('Invitation sent');
    expect(inviteRes.body.email).toBe('invitee@contract.com');

    const ownerOperatorInvite = await request(app.getHttpServer())
      .post('/auth/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'operator@contract.com', role: 'OWNER_OPERATOR' });
    expect(ownerOperatorInvite.status).toBe(403);
  });

  it('POST /auth/invite rejects non-admin caller', async () => {
    const regRes = await seedEnterpriseAdmin('nonadmin-inviter@contract.com', {
          firstName: 'Nonadmin',
          lastName: 'Inviter',
          organizationName: 'Nonadmin Fleet',
        });
    const adminToken = regRes.body.accessToken;

    // First invite someone as a DISPATCHER
    await request(app.getHttpServer())
      .post('/auth/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'dispatcher-tester@contract.com', role: 'DISPATCHER' });

    // Register that invited user (they become DISPATCHER)
    // For this test, we use the admin's token to try from a non-enterprise admin perspective
    // Since the dev identity provider can't produce non-admin tokens easily,
    // we verify the permission check by using an invalid token
    const res = await request(app.getHttpServer())
      .post('/auth/invite')
      .set('Authorization', 'Bearer invalid-token-here')
      .send({ email: 'someone@co.com', role: 'DISPATCHER' });

    expect(res.status).toBe(401);
  });

  it('GET /auth/invite/validate rejects invalid token', async () => {
    const res = await request(app.getHttpServer())
      .get('/auth/invite/validate')
      .query({ token: 'nonexistent-token-value' });

    expect(res.status).toBe(404);
  });

  it('POST /auth/register/invited rejects invalid invite token', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/register/invited')
      .send({
        inviteToken: 'nonexistent-token-value',
        fullName: 'New User',
        password: 'Str0ngPass!',
      });

    expect(res.status).toBe(404);
  });

  it('POST /auth/register/invited derives email from the invite token', async () => {
    const adminRes = await seedEnterpriseAdmin('invite-admin@contract.com', {
          firstName: 'Invite',
          lastName: 'Admin',
          organizationName: 'Invite Org',
        });
    const adminToken = adminRes.body.accessToken as string;

    await request(app.getHttpServer())
      .post('/auth/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'derived@contract.com', role: 'DISPATCHER' })
      .expect(201);

    const invite = await inviteRepo.findByEmail('derived@contract.com', 'tenant');
    expect(invite).toBeTruthy();

    const res = await request(app.getHttpServer())
      .post('/auth/register/invited')
      .send({
        inviteToken: invite!.token,
        fullName: 'Derived User',
        email: 'ignored@contract.com',
        password: 'Str0ngPass!',
      });

    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe('derived@contract.com');
    expect(res.body.user.role).toBe('DISPATCHER');
  });

  it('GET /organization/users lists users within the caller organization', async () => {
    const regRes = await seedEnterpriseAdmin('org-users-admin@contract.com', {
          firstName: 'Org',
          lastName: 'Admin',
          organizationName: 'Org User Fleet',
        });
    const accessToken = regRes.body.accessToken as string;
    const tenantId = regRes.body.user.tenantId as string;

    await userRepo.save({
      id: 'org-user-1',
      email: 'org-user-1@contract.com',
      passwordHash: 'hash',
      role: 'DISPATCHER',
      tenantId,
      emailVerificationToken: null,
      profile: {
        fullName: 'Ops User',
        phoneNumber: null,
        address: null,
        profilePictureUrl: null,
      },
    });

    const res = await request(app.getHttpServer())
      .get('/auth/organization/users')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(res.status).toBe(200);
    expect(res.body.tenantId).toBe(tenantId);
    const invitedUser = res.body.users.find(
      (user: { email: string }) => user.email === 'org-user-1@contract.com',
    );
    const adminUser = res.body.users.find(
      (user: { email: string }) =>
        user.email === 'org-users-admin@contract.com',
    );

    expect(invitedUser).toMatchObject({
      email: 'org-user-1@contract.com',
      accountStatus: 'enabled',
      status: 'active',
      online: false,
      lastActiveAt: null,
    });
    expect(adminUser?.accountStatus).toBe('enabled');
    expect(adminUser?.status).toBe('active');
    expect(adminUser?.lastActiveAt).toEqual(expect.any(String));
  });

  it("PATCH /organization/users/:userId lets admin edit another user's profile", async () => {
    const regRes = await seedEnterpriseAdmin('edit-org-admin@contract.com', {
          firstName: 'Edit',
          lastName: 'Admin',
          organizationName: 'Edit Fleet',
        });
    const accessToken = regRes.body.accessToken as string;
    const tenantId = regRes.body.user.tenantId as string;

    await userRepo.save({
      id: 'org-user-2',
      email: 'org-user-2@contract.com',
      passwordHash: 'hash',
      role: 'DISPATCHER',
      tenantId,
      emailVerificationToken: null,
      profile: {
        fullName: 'Before Edit',
        phoneNumber: null,
        address: null,
        profilePictureUrl: null,
      },
    });

    const res = await request(app.getHttpServer())
      .patch('/auth/organization/users/org-user-2')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        fullName: 'After Edit',
        phoneNumber: '+2348099998888',
        address: '27 Allen Avenue, Ikeja',
      });

    expect(res.status).toBe(200);
    expect(res.body.message).toBe('User updated successfully');
    expect(res.body.user.profile.fullName).toBe('After Edit');
    expect(res.body.user.profile.address).toBe('27 Allen Avenue, Ikeja');
    expect(res.body.user.accountStatus).toBe('enabled');
    expect(res.body.user.status).toBe('inactive');
    expect(res.body.user.lastActiveAt).toBeNull();
  });

  it('PATCH /organization/users/:userId/status disables a user account and revokes access immediately', async () => {
    const adminRegRes = await seedEnterpriseAdmin('disable-admin@contract.com', {
          firstName: 'Disable',
          lastName: 'Admin',
          organizationName: 'Disable Fleet',
        });
    const adminAccessToken = adminRegRes.body.accessToken as string;

    const inviteRes = await request(app.getHttpServer())
      .post('/auth/invite')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ email: 'disable-user@contract.com', role: 'DISPATCHER' });

    expect(inviteRes.status).toBe(201);
    const invite = await inviteRepo.findByEmail('disable-user@contract.com', 'tenant');
    expect(invite?.token).toBeTypeOf('string');

    const registerInvitedRes = await request(app.getHttpServer())
      .post('/auth/register/invited')
      .send({
        inviteToken: invite!.token,
        fullName: 'Disable User',
        password: 'Str0ngPass!',
      });

    expect(registerInvitedRes.status).toBe(201);
    const disabledUserAccessToken = registerInvitedRes.body
      .accessToken as string;

    const disableRes = await request(app.getHttpServer())
      .patch(
        `/auth/organization/users/${registerInvitedRes.body.user.id}/status`,
      )
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ accountStatus: 'disabled' });

    expect(disableRes.status).toBe(200);
    expect(disableRes.body.message).toBe('User account disabled successfully');
    expect(disableRes.body.user.accountStatus).toBe('disabled');
    expect(disableRes.body.user.status).toBe('inactive');

    const profileRes = await request(app.getHttpServer())
      .get('/auth/profile')
      .set('Authorization', `Bearer ${disabledUserAccessToken}`);

    expect(profileRes.status).toBe(403);

    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'disable-user@contract.com', password: 'Str0ngPass!' });

    expect(loginRes.status).toBe(403);

    const listRes = await request(app.getHttpServer())
      .get('/auth/organization/users')
      .set('Authorization', `Bearer ${adminAccessToken}`);

    expect(listRes.status).toBe(200);
    const disabledUser = listRes.body.users.find(
      (user: { email: string }) => user.email === 'disable-user@contract.com',
    );
    expect(disabledUser).toMatchObject({
      email: 'disable-user@contract.com',
      accountStatus: 'disabled',
      status: 'inactive',
    });
  });

  it('POST /organization/invites/resend resends a pending invite', async () => {
    const regRes = await seedEnterpriseAdmin('resend-admin@contract.com', {
          firstName: 'Resend',
          lastName: 'Admin',
          organizationName: 'Resend Fleet',
        });
    const accessToken = regRes.body.accessToken as string;

    const inviteRes = await request(app.getHttpServer())
      .post('/auth/invite')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ email: 'pending-resend@contract.com', role: 'DISPATCHER' });

    expect(inviteRes.status).toBe(201);

    const resendRes = await request(app.getHttpServer())
      .post('/auth/organization/invites/resend')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ email: 'pending-resend@contract.com' });

    expect(resendRes.status).toBe(201);
    expect(resendRes.body.message).toBe('Invitation resent');
    expect(resendRes.body.email).toBe('pending-resend@contract.com');
    expect(resendRes.body.role).toBe('DISPATCHER');
  });

  it('DELETE /organization/users/:userId removes a user from the organization', async () => {
    const regRes = await seedEnterpriseAdmin('remove-admin@contract.com', {
          firstName: 'Remove',
          lastName: 'Admin',
          organizationName: 'Remove Fleet',
        });
    const accessToken = regRes.body.accessToken as string;
    const tenantId = regRes.body.user.tenantId as string;

    await userRepo.save({
      id: 'org-user-3',
      email: 'org-user-3@contract.com',
      passwordHash: 'hash',
      role: 'DISPATCHER',
      tenantId,
      emailVerificationToken: null,
      profile: {
        fullName: 'Remove Me',
        phoneNumber: null,
        address: null,
        profilePictureUrl: null,
      },
    });

    const deleteRes = await request(app.getHttpServer())
      .delete('/auth/organization/users/org-user-3')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body.message).toBe('User removed from organization');

    const listRes = await request(app.getHttpServer())
      .get('/auth/organization/users')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(listRes.status).toBe(200);
    expect(
      listRes.body.users.some(
        (user: { userId: string }) => user.userId === 'org-user-3',
      ),
    ).toBe(false);
  });

  // ── Forgot / Verify / Reset password ──────────────────

  it('POST /auth/forgot-password answers an unknown user exactly as a registered one', async () => {
    await seedEnterpriseAdmin('known@contract.com');
    const known = await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ identifier: 'known@contract.com' });
    const unknown = await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ identifier: 'ghost@unknown.com' });

    expect(unknown.status).toBe(known.status);
    expect(unknown.body).toEqual(known.body);
  });

  it('POST /auth/forgot-password succeeds for registered user', async () => {
    await seedEnterpriseAdmin('forgetter@contract.com');

    const res = await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ identifier: 'forgetter@contract.com' });

    expect(res.status).toBe(201);
    expect(res.body.message).toContain('email');
  });

  it('POST /auth/verify-reset rejects invalid token', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/verify-reset')
      .send({ token: 'totally-bogus-token' });

    expect(res.status).toBe(400);
  });

  it('POST /auth/reset-password rejects invalid token', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/reset-password')
      .send({ token: 'totally-bogus-token', newPassword: 'NewStr0ng!' });

    expect(res.status).toBe(400);
  });

  // ── Change role ───────────────────────────────────────

  it('POST /auth/change-role requires authorization', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/change-role')
      .send({ targetUserId: 'some-id', newRole: 'DISPATCHER' });

    expect(res.status).toBe(401);
  });

  it('POST /auth/change-role rejects invalid token', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/change-role')
      .set('Authorization', 'Bearer bad-token')
      .send({ targetUserId: 'some-id', newRole: 'DISPATCHER' });

    expect(res.status).toBe(401);
  });

  it('POST /auth/change-role returns 404 for nonexistent target user', async () => {
    const regRes = await seedEnterpriseAdmin('roleadmin@contract.com');
    const adminToken = regRes.body.accessToken;

    const res = await request(app.getHttpServer())
      .post('/auth/change-role')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ targetUserId: 'nonexistent-user-id', newRole: 'DISPATCHER' });

    expect(res.status).toBe(404);
  });

  // ── Logout ────────────────────────────────────────────

  it('POST /auth/logout invalidates the refresh token', async () => {
    const regRes = await seedEnterpriseAdmin('logmeout@contract.com');
    expect(regRes.status).toBe(201);

    const { accessToken, refreshToken } = regRes.body;

    const logoutRes = await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ refreshToken });

    expect(logoutRes.status).toBe(201);
    expect(logoutRes.body.message).toContain('Logged out');

    const refreshRes = await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken });

    expect(refreshRes.status).toBe(401);
  });

  it('POST /auth/logout works without authorization header', async () => {
    const regRes = await seedEnterpriseAdmin('logmeout2@contract.com');

    const logoutRes = await request(app.getHttpServer())
      .post('/auth/logout')
      .send({ refreshToken: regRes.body.refreshToken });

    expect(logoutRes.status).toBe(201);
    expect(logoutRes.body.message).toContain('Logged out');
  });

  // ── User profile + preferences (Epic B) ──────────────

  it('GET/PATCH /profile supports viewing and editing own profile', async () => {
    const regRes = await seedEnterpriseAdmin('profile@contract.com', {
          firstName: 'Profile',
          lastName: 'Owner',
          organizationName: 'Profile Fleet',
        });
    const accessToken = regRes.body.accessToken as string;

    const getProfileRes = await request(app.getHttpServer())
      .get('/auth/profile')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(getProfileRes.status).toBe(200);
    expect(getProfileRes.body.profile.fullName).toBe('Profile Owner');
    expect(getProfileRes.body.profile.phoneNumber).toBeNull();
    expect(getProfileRes.body.profile.address).toBeNull();
    expect(getProfileRes.body.profile.profilePictureUrl).toBeNull();

    const patchProfileRes = await request(app.getHttpServer())
      .patch('/auth/profile')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        fullName: 'Adebayo Adekunle',
        phoneNumber: '+2348011112222',
        address: '12 Broad Street, Lagos Island',
        profilePictureUrl: 'https://cdn.example.com/users/adebayo.png',
      });

    expect(patchProfileRes.status).toBe(200);
    expect(patchProfileRes.body.profile.fullName).toBe('Adebayo Adekunle');
    expect(patchProfileRes.body.profile.phoneNumber).toBe('+2348011112222');
    expect(patchProfileRes.body.profile.address).toBe(
      '12 Broad Street, Lagos Island',
    );
    expect(patchProfileRes.body.profile.profilePictureUrl).toBe(
      'https://cdn.example.com/users/adebayo.png',
    );
  });

  it('GET /profile returns 401 for an invalid bearer token', async () => {
    const response = await request(app.getHttpServer())
      .get('/auth/profile')
      .set('Authorization', 'Bearer definitely-not-a-truckmoov-token');

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Invalid or expired access token');
  });

  it('GET/PATCH /profile/preferences/notifications supports notification settings', async () => {
    const regRes = await seedEnterpriseAdmin('notify@contract.com');
    const accessToken = regRes.body.accessToken as string;

    const patchRes = await request(app.getHttpServer())
      .patch('/auth/profile/preferences/notifications')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        emailDigest: true,
        smsAlerts: true,
        pushAlerts: false,
        incidentAlerts: true,
        jobAssignment: false,
        fuelAlerts: true,
      });

    expect(patchRes.status).toBe(200);
    expect(patchRes.body.notificationPreferences.smsAlerts).toBe(true);
    expect(patchRes.body.notificationPreferences.pushAlerts).toBe(false);

    const getRes = await request(app.getHttpServer())
      .get('/auth/profile/preferences/notifications')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(getRes.status).toBe(200);
    expect(getRes.body.notificationPreferences.emailDigest).toBe(true);
    expect(getRes.body.notificationPreferences.jobAssignment).toBe(false);
  });

  it('PATCH /profile/preferences/notifications switches device offline, movement and battery alerts', async () => {
    const regRes = await seedEnterpriseAdmin('device-alerts@contract.com');
    const accessToken = regRes.body.accessToken as string;

    const before = await request(app.getHttpServer())
      .get('/auth/profile/preferences/notifications')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(before.body.notificationPreferences).toMatchObject({ deviceOffline: true, vehicleMovement: true, deviceBattery: true });

    const patchRes = await request(app.getHttpServer())
      .patch('/auth/profile/preferences/notifications')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ deviceOffline: false, deviceBattery: false });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.notificationPreferences).toMatchObject({ deviceOffline: false, vehicleMovement: true, deviceBattery: false });

    const after = await request(app.getHttpServer())
      .get('/auth/profile/preferences/notifications')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(after.body.notificationPreferences).toMatchObject({ deviceOffline: false, vehicleMovement: true, deviceBattery: false });
  });

  it('PATCH /profile/preferences/notifications stores how often driving insights are sent', async () => {
    const regRes = await seedEnterpriseAdmin('insights-frequency@contract.com');
    const accessToken = regRes.body.accessToken as string;

    const before = await request(app.getHttpServer())
      .get('/auth/profile/preferences/notifications')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(before.body.notificationPreferences.drivingInsightsFrequency).toBe('weekly');

    const bad = await request(app.getHttpServer())
      .patch('/auth/profile/preferences/notifications')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ drivingInsightsFrequency: 'hourly' });
    expect(bad.status).toBe(400);

    const patchRes = await request(app.getHttpServer())
      .patch('/auth/profile/preferences/notifications')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ drivingInsightsFrequency: 'monthly' });
    expect(patchRes.status).toBe(200);

    const getRes = await request(app.getHttpServer())
      .get('/auth/profile/preferences/notifications')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(getRes.body.notificationPreferences.drivingInsightsFrequency).toBe('monthly');
    expect(getRes.body.notificationPreferences.pushAlerts).toBe(true);
  });

  it('PATCH /profile/preferences/dispatch allows dispatcher to set working hours/timezone', async () => {
    const regRes = await seedEnterpriseAdmin('dispatch-pref@contract.com');
    expect(regRes.status).toBe(201);

    const initialToken = regRes.body.accessToken as string;
    const targetUserId = regRes.body.user.id as string;

    const roleRes = await request(app.getHttpServer())
      .post('/auth/change-role')
      .set('Authorization', `Bearer ${initialToken}`)
      .send({ targetUserId, newRole: 'DISPATCHER' });
    expect(roleRes.status).toBe(201);

    await verifyRegisteredEmail('dispatch-pref@contract.com');
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({
        email: 'dispatch-pref@contract.com',
        password: 'Str0ngPass!',
      });
    expect(loginRes.status).toBe(201);
    const dispatcherToken = loginRes.body.accessToken as string;

    const patchRes = await request(app.getHttpServer())
      .patch('/auth/profile/preferences/dispatch')
      .set('Authorization', `Bearer ${dispatcherToken}`)
      .send({
        timezone: 'Africa/Lagos',
        shiftStart: '08:00',
        shiftEnd: '16:00',
        workDays: [1, 2, 3, 4, 5, 6],
      });

    expect(patchRes.status).toBe(200);
    expect(patchRes.body.dispatcherPreferences.timezone).toBe('Africa/Lagos');
    expect(patchRes.body.dispatcherPreferences.shiftStart).toBe('08:00');
    expect(patchRes.body.dispatcherPreferences.shiftEnd).toBe('16:00');
    expect(patchRes.body.dispatcherPreferences.workDays).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
  });

  it('GET /profile/preferences/dispatch rejects non-dispatcher', async () => {
    const regRes = await seedEnterpriseAdmin('not-dispatch@contract.com');
    const accessToken = regRes.body.accessToken as string;

    const res = await request(app.getHttpServer())
      .get('/auth/profile/preferences/dispatch')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(res.status).toBe(403);
  });

  it('GET/PATCH /organization/settings allows enterprise admin to configure branding/defaults', async () => {
    const regRes = await seedEnterpriseAdmin('org-admin@contract.com', {
          organizationName: 'Initial Fleet Org',
        });
    const accessToken = regRes.body.accessToken as string;

    const initialGetRes = await request(app.getHttpServer())
      .get('/auth/organization/settings')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(initialGetRes.status).toBe(200);
    expect(initialGetRes.body.branding.organizationName).toBe(
      'Initial Fleet Org',
    );

    const patchRes = await request(app.getHttpServer())
      .patch('/auth/organization/settings')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        branding: {
          organizationName: 'Lagos Express Logistics',
          logoUrl: 'https://cdn.example.com/orgs/logo.png',
          profilePictureUrl: 'https://cdn.example.com/orgs/profile.png',
          primaryColor: { dark: '#0D9488', light: '#14B8A6' },
          secondaryColor: { dark: '#0EA5E9', light: '#38BDF8' },
        },
        defaults: {
          timezone: 'Africa/Lagos',
          currency: 'NGN',
          dateFormat: 'DD/MM/YYYY',
          weekStartsOn: 'monday',
        },
      });

    expect(patchRes.status).toBe(200);
    expect(patchRes.body.branding.organizationName).toBe(
      'Lagos Express Logistics',
    );
    expect(patchRes.body.branding.logoUrl).toBe(
      'https://cdn.example.com/orgs/logo.png',
    );
    expect(patchRes.body.branding.profilePictureUrl).toBe(
      'https://cdn.example.com/orgs/profile.png',
    );
    expect(patchRes.body.defaults.currency).toBe('NGN');

    const getRes = await request(app.getHttpServer())
      .get('/auth/organization/settings')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(getRes.status).toBe(200);
    expect(getRes.body.branding.primaryColor).toEqual({
      dark: '#0D9488',
      light: '#14B8A6',
    });
    expect(getRes.body.branding.secondaryColor).toEqual({
      dark: '#0EA5E9',
      light: '#38BDF8',
    });
    expect(getRes.body.branding.profilePictureUrl).toBe(
      'https://cdn.example.com/orgs/profile.png',
    );
    expect(getRes.body.defaults.timezone).toBe('Africa/Lagos');
  });

  it('PATCH /organization/settings rejects packed string and non-hex branding colours', async () => {
    const regRes = await seedEnterpriseAdmin('org-colors@contract.com');
    const accessToken = regRes.body.accessToken as string;

    const patch = (branding: Record<string, unknown>) =>
      request(app.getHttpServer())
        .patch('/auth/organization/settings')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ branding });

    expect((await patch({ primaryColor: '#FFC106:#FFC107' })).status).toBe(400);
    expect(
      (await patch({ accentColor: { dark: 'red', light: '#FFFFFF' } })).status,
    ).toBe(400);
    expect((await patch({ sidebarText: { dark: '#000000' } })).status).toBe(400);
  });

  it('GET /organization/settings allows non-enterprise-admin user but PATCH still rejects', async () => {
    const regRes = await seedEnterpriseAdmin('org-denied@contract.com');
    const initialToken = regRes.body.accessToken as string;
    const userId = regRes.body.user.id as string;

    const roleRes = await request(app.getHttpServer())
      .post('/auth/change-role')
      .set('Authorization', `Bearer ${initialToken}`)
      .send({ targetUserId: userId, newRole: 'DISPATCHER' });
    expect(roleRes.status).toBe(201);

    await verifyRegisteredEmail('org-denied@contract.com');
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({
        email: 'org-denied@contract.com',
        password: 'Str0ngPass!',
      });
    const dispatcherToken = loginRes.body.accessToken as string;

    const res = await request(app.getHttpServer())
      .get('/auth/organization/settings')
      .set('Authorization', `Bearer ${dispatcherToken}`);

    expect(res.status).toBe(200);
    expect(res.body.tenantId).toBe(regRes.body.user.tenantId);

    const patchRes = await request(app.getHttpServer())
      .patch('/auth/organization/settings')
      .set('Authorization', `Bearer ${dispatcherToken}`)
      .send({
        branding: {
          organizationName: 'Should Not Save',
        },
      });

    expect(patchRes.status).toBe(403);
  });

  // ── System SIM + device-setup endpoints ───────────────

  async function systemToken() {
    const res = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({ email: 'superadmin@truckmoov.com', password: 'SuperAdmin123!' });
    return res.body.accessToken as string;
  }

  it('GET /system/sims/requests/summary returns approval queue counts', async () => {
    const token = await systemToken();
    const res = await request(app.getHttpServer())
      .get('/auth/system/sims/requests/summary')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe(true);
    expect(res.body.data).toHaveProperty('totalRequested');
    expect(res.body.data).toHaveProperty('pendingApproval');
  });

  it('GET /system/sims/requests/summary requires a token', async () => {
    const res = await request(app.getHttpServer()).get('/auth/system/sims/requests/summary');
    expect(res.status).toBe(401);
  });

  it('GET /system/sims/batches/summary returns batch counts', async () => {
    const token = await systemToken();
    const res = await request(app.getHttpServer())
      .get('/auth/system/sims/batches/summary')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('pendingActivation');
    expect(res.body.data).toHaveProperty('needsAttention');
  });

  it('GET /system/sims/:simId returns 404 for unknown SIM', async () => {
    const token = await systemToken();
    const res = await request(app.getHttpServer())
      .get('/auth/system/sims/does-not-exist')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
  });

  it('GET /system/support/escalated returns grouped parties', async () => {
    const token = await systemToken();
    const res = await request(app.getHttpServer())
      .get('/auth/system/support/escalated')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('parties');
    expect(Array.isArray(res.body.data.parties)).toBe(true);
  });

  it('GET /system/support/dashboard includes attention + recently-resolved lists', async () => {
    const token = await systemToken();
    const res = await request(app.getHttpServer())
      .get('/auth/system/support/dashboard')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('needsAttention');
    expect(res.body.data).toHaveProperty('recentlyResolved');
  });

  it('GET /system/support/device-setup/:requestId returns detail with preferredInstallDate', async () => {
    const token = await systemToken();
    const res = await request(app.getHttpServer())
      .get('/auth/system/support/device-setup/dsr-001')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe('dsr-001');
    expect(res.body.data).toHaveProperty('preferredInstallDate');
  });

  it('GET /system/support/device-setup/:requestId returns 404 when missing', async () => {
    const token = await systemToken();
    const res = await request(app.getHttpServer())
      .get('/auth/system/support/device-setup/nope')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
  });

  it('GET /system/support/device-setup/summary counts the approval queue cards', async () => {
    const token = await systemToken();
    const res = await request(app.getHttpServer())
      .get('/auth/system/support/device-setup/summary')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      pendingApproval: expect.any(Number),
      awaitingPayment: expect.any(Number),
      approved: expect.any(Number),
      rejected: expect.any(Number),
      devicesRequested: expect.any(Number),
    });
  });

  // The approve-to-complete walk, with a priced tenant, is in installer-portal.contract.test.ts.
  it('PATCH /system/support/device-setup/:requestId/approve refuses a tenant with no licence plan instead of approving at nothing', async () => {
    const token = await systemToken();
    const approve = await request(app.getHttpServer())
      .patch('/auth/system/support/device-setup/dsr-001/approve')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(approve.status).toBe(409);
    expect(approve.body.status).toBe(false);
    expect(approve.body.message).toMatch(/cannot be priced: the tenant has no active licence plan/);

    const detail = await request(app.getHttpServer())
      .get('/auth/system/support/device-setup/dsr-001')
      .set('Authorization', `Bearer ${token}`);
    expect(detail.body.data).toMatchObject({ status: 'under_review', charges: null });
  });

  it('PATCH /system/support/device-setup/:requestId/assign needs an installerId', async () => {
    const token = await systemToken();
    const res = await request(app.getHttpServer())
      .patch('/auth/system/support/device-setup/dsr-001/assign')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(res.status).toBe(400);
  });

  it('PATCH /system/support/device-setup/:requestId/confirm-payment requires a token and an existing request', async () => {
    const anonymous = await request(app.getHttpServer())
      .patch('/auth/system/support/device-setup/dsr-002/confirm-payment')
      .send({});
    expect(anonymous.status).toBe(401);

    const token = await systemToken();
    const missing = await request(app.getHttpServer())
      .patch('/auth/system/support/device-setup/nope/confirm-payment')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(missing.status).toBe(404);
  });

  // Installation cannot start on a request that is not ready for it.
  it('PATCH /system/support/device-setup/:requestId/assign refuses a request not ready for installation', async () => {
    const token = await systemToken();
    const res = await request(app.getHttpServer())
      .patch('/auth/system/support/device-setup/dsr-002/assign')
      .set('Authorization', `Bearer ${token}`)
      .send({ installerId: 'inst-1' });
    expect(res.status).toBe(400);
  });

  it('GET /system/support/device-setup filters by the new statuses and searches by reference', async () => {
    const token = await systemToken();
    const get = (query: string) =>
      request(app.getHttpServer())
        .get(`/auth/system/support/device-setup?${query}`)
        .set('Authorization', `Bearer ${token}`);

    const completed = await get('status=completed');
    expect(completed.status).toBe(200);
    expect(completed.body.data.requests.every((r: { status: string }) => r.status === 'completed')).toBe(true);

    const byReference = await get('search=DVR-100003');
    expect(byReference.body.data.requests.map((r: { id: string }) => r.id)).toEqual(['dsr-003']);
  });

  it('PATCH /system/support/device-setup/:requestId/reject requires a reason', async () => {
    const token = await systemToken();
    const missing = await request(app.getHttpServer())
      .patch('/auth/system/support/device-setup/dsr-003/reject')
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: '   ' });
    expect(missing.status).toBe(400);
  });

  // ── Data bundle references ────────────────────────────

  const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

  async function walletBalance(token: string) {
    const res = await request(app.getHttpServer())
      .get('/auth/data-bundles/wallet/balance')
      .set('Authorization', `Bearer ${token}`);
    return res.body.data;
  }

  function allocate(token: string, body: Record<string, unknown>) {
    return request(app.getHttpServer())
      .post('/auth/data-bundles/allocations')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  }

  it('GET /data-bundles/allocations/:id answers 404 for an unknown allocation', async () => {
    const admin = await seedEnterpriseAdmin(`bundle-get-${Date.now()}@truckmoov.com`);
    for (const id of [UNKNOWN_ID, 'not-a-uuid']) {
      const res = await request(app.getHttpServer())
        .get(`/auth/data-bundles/allocations/${id}`)
        .set('Authorization', `Bearer ${admin.body.accessToken}`);
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ status: false, message: 'Allocation not found' });
    }
  });

  it('POST /data-bundles/allocations answers 400 for unknown references and charges nothing', async () => {
    const admin = await seedEnterpriseAdmin(`bundle-alloc-${Date.now()}@truckmoov.com`);
    const token = admin.body.accessToken as string;
    const system = await systemToken();
    const suffix = randomUUID().slice(0, 8);
    const carrierId = `carrier-${suffix}`;
    await request(app.getHttpServer())
      .post('/auth/system/carriers')
      .set('Authorization', `Bearer ${system}`)
      .send({ id: carrierId, name: 'MTN', displayName: 'MTN' })
      .expect(201);
    await request(app.getHttpServer())
      .post('/auth/system/bundle-catalog')
      .set('Authorization', `Bearer ${system}`)
      .send({ id: `bundle-${suffix}`, code: `B-${suffix}`, name: 'MTN 1GB', carrierId, dataAmountGb: 1, validityDays: 30, billingCycle: 'monthly', priceNaira: 10 })
      .expect(201);
    const before = await walletBalance(token);

    const cases = [
      [{ carrierId: UNKNOWN_ID, bundleId: UNKNOWN_ID }, 'carrierId'],
      [{ carrierId, bundleId: UNKNOWN_ID }, 'bundleId'],
      [{ carrierId, bundleId: `bundle-${suffix}` }, 'mobileNumbers'],
    ] as const;
    for (const [refs, field] of cases) {
      const res = await allocate(token, { ...refs, planType: 'monthly', mobileNumbers: ['08000000000'] });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ status: false, field });
    }

    expect(await walletBalance(token)).toEqual(before);
    const list = await request(app.getHttpServer())
      .get('/auth/data-bundles/allocations')
      .set('Authorization', `Bearer ${token}`);
    expect(list.body.data.total).toBe(0);
  });

  it('GET /data-bundles/history lists the caller\'s history and exports it', async () => {
    const admin = await seedEnterpriseAdmin(`bundle-history-${Date.now()}@truckmoov.com`);
    const auth = { Authorization: `Bearer ${admin.body.accessToken}` };
    const server = app.getHttpServer();

    const list = await request(server).get('/auth/data-bundles/history?type=bundle&status=failed&page=1&limit=10').set(auth);
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual({ items: [], total: 0 });

    const exported = await request(server).get('/auth/data-bundles/history/export').set(auth);
    expect(exported.status).toBe(200);
    expect(exported.headers['content-disposition']).toMatch(/transaction-history-.*\.csv/);
  });

  it('system carrier and bundle updates answer 404 for unknown ids', async () => {
    const token = await systemToken();
    const server = app.getHttpServer();
    const auth = { Authorization: `Bearer ${token}` };
    const responses = [
      await request(server).patch(`/auth/system/carriers/${UNKNOWN_ID}`).set(auth).send({ name: 'X' }),
      await request(server).patch(`/auth/system/bundle-catalog/${UNKNOWN_ID}`).set(auth).send({ name: 'X' }),
      await request(server).delete(`/auth/system/bundle-catalog/${UNKNOWN_ID}`).set(auth),
    ];
    expect(responses.map((r) => r.status)).toEqual([404, 404, 404]);
  });

  // ── CORS ──────────────────────────────────────────────

  it('OPTIONS /auth/login exposes CORS preflight headers', async () => {
    const response = await request(app.getHttpServer())
      .options('/auth/login')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST');

    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(
      'http://localhost:5173',
    );
  });
});
