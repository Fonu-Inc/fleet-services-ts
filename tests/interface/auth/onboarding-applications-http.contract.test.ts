import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, afterAll, beforeAll, expect, it, vi } from 'vitest';
import { seedAdminPricing } from '../../support/admin-pricing';

const PDF = Buffer.concat([Buffer.from('%PDF-1.7'), Buffer.alloc(128)]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(128),
]);
// Uploads are only sniffed, but a signature is decoded and drawn into the
// signed agreement, so that one has to be a PNG a decoder accepts.
const REAL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

// What an enterprise applicant uploads once for the whole application. Each
// vehicle's licence, proof of ownership and roadworthiness certificate come with the vehicle.
const DOCUMENT_TYPES = [
  'customer_request_letter',
  'cac_document',
  'tax_certificate_or_tin',
  'signature_card',
  'utility_bill',
  'identification_card',
];

const VEHICLE = {
  registrationNumber: 'LAG-123-ABC',
  vehicleType: 'truck',
  make: 'Toyota',
  model: 'Hilux',
};

function applicationPayload(overrides: Record<string, string> = {}) {
  const mailbox = (overrides.businessEmail ?? 'jane@arne.com').split('@')[0];
  return {
    applicantType: 'enterprise',
    organizationName: `Arne logistics ${mailbox} Ltd`,
    businessEmail: 'jane@arne.com',
    organizationPhone: '+234 80 0000 0000',
    contactFullName: 'Jane Doe',
    contactRole: 'Fleet Manager',
    m2mPlanCode: 'm2m_standard',
    streetAddress: 'Mazi Fedelis Street',
    city: 'Abuja Municipal Area Council',
    state: 'FCT',
    ...overrides,
  };
}

describe('Onboarding applications HTTP contract', () => {
  let app: INestApplication;
  let codeFor: (applicationId: string, channel: string) => Promise<string>;
  let sentEmails: Array<{
    to: string;
    subject: string;
    variables?: Record<string, string>;
  }>;
  let sentCodes: Array<{
    channel: string;
    to: string;
    body: string;
    otp?: string;
  }>;

  const previousBackend = process.env.PERSISTENCE_BACKEND;
  const previousSuperadminEmail = process.env.SUPERADMIN_EMAIL;
  const previousSuperadminPassword = process.env.SUPERADMIN_PASSWORD;
  const previousSuperadminTenantId = process.env.SUPERADMIN_TENANT_ID;

  beforeAll(async () => {
    process.env.PERSISTENCE_BACKEND = 'in-memory';
    process.env.SUPERADMIN_EMAIL = 'superadmin@truckmoov.com';
    process.env.SUPERADMIN_PASSWORD = 'SuperAdmin123!';
    process.env.SUPERADMIN_FULL_NAME = 'Truckmoov Super Admin';
    process.env.SUPERADMIN_TENANT_ID = 'system';
    // The whole file runs from one address, so the per-IP bound is lifted here.
    // Per-application code limits and the token check are what these tests
    // exercise, and they are unaffected by this.
    process.env.ONBOARDING_RATE_LIMIT_RPS = '1000';
    process.env.ONBOARDING_RATE_LIMIT_BURST = '100000';
    process.env.EMAIL_CHECK_RATE_LIMIT_BURST = '100000';
    process.env.DOCUMENT_ENCRYPTION_KEYS = `test:${Buffer.alloc(32, 9).toString('base64')}`;
    vi.resetModules();

    const { AppModule } = await import('../../../apps/auth/src/app.module');

    const { ObjectStorageService } = await import('@shared/object-storage');

    // There is no bucket in the test environment. Everything except the byte
    // write is exercised for real; the store itself is recorded in memory.
    const storedObjects = new Map<string, { contentType: string }>();
    const objectStorageStub = {
      async putObject(input: { key: string; contentType: string }) {
        storedObjects.set(input.key, { contentType: input.contentType });
        return input.key;
      },
      async deleteObject(key: string) {
        storedObjects.delete(key);
      },
      async createPresignedDownloadUrl(input: { key: string }) {
        return `https://objects.test/${input.key}?signed=1`;
      },
      hasPublicBaseUrl() {
        return false;
      },
    };

    const { MailerService } = await import('@shared/mailer');
    const { NotificationSendClient } = await import('@auth/onboarding');

    // No SMTP and no notification service in tests. The notifiers run for
    // real; only the transports they reach are recorded.
    sentEmails = [];
    const mailerStub = {
      useSupportContacts() {},
      async supportEmail() {
        return "support@example.com";
      },
      async send(input: {
        to: string;
        subject: string;
        variables?: Record<string, string>;
      }) {
        sentEmails.push(input);
      },
    };

    sentCodes = [];
    const notificationStub = {
      async send(input: { channel: string; to: string; body: string; otp?: string }) {
        sentCodes.push(input);
      },
    };

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ObjectStorageService)
      .useValue(objectStorageStub)
      .overrideProvider(MailerService)
      .useValue(mailerStub)
      .overrideProvider(NotificationSendClient)
      .useValue(notificationStub)
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('auth');
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );

    // Codes never leave the transports in readable form anywhere else: they are
    // stored hashed, so a test reads the one that was actually delivered.
    codeFor = async (_applicationId: string, channel: string) => {
      const sent = sentCodes.filter((code) => code.channel === (channel === 'email' ? 'email' : 'sms')).at(-1);
      if (!sent?.otp) throw new Error(`no ${channel} code was sent`);
      return sent.otp;
    };

    await app.listen(0, '127.0.0.1');
    await seedAdminPricing(app);
  });

  afterAll(async () => {
    await app.close();
    process.env.PERSISTENCE_BACKEND = previousBackend;
    process.env.SUPERADMIN_EMAIL = previousSuperadminEmail;
    process.env.SUPERADMIN_PASSWORD = previousSuperadminPassword;
    process.env.SUPERADMIN_TENANT_ID = previousSuperadminTenantId;
    delete process.env.ONBOARDING_RATE_LIMIT_RPS;
    delete process.env.EMAIL_CHECK_RATE_LIMIT_BURST;
    delete process.env.DOCUMENT_ENCRYPTION_KEYS;
    delete process.env.ONBOARDING_RATE_LIMIT_BURST;
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  // Signed in once: the per-IP login limit allows only a handful of sign-ins.
  let adminToken: string | undefined;
  async function systemToken(): Promise<string> {
    if (adminToken) return adminToken;
    const res = await request(app.getHttpServer())
      .post('/auth/system/login')
      .send({
        email: 'superadmin@truckmoov.com',
        password: 'SuperAdmin123!',
      });
    adminToken = res.body.accessToken as string;
    return adminToken;
  }

  // Each application gets its own phone: OTP sends are limited per phone number.
  let applications = 0;
  async function startApplication(email: string) {
    const phone = `+234 80 0000 ${String(applications++).padStart(4, '0')}`;
    const res = await request(app.getHttpServer())
      .post('/auth/onboarding/applications')
      .send(applicationPayload({ businessEmail: email, organizationPhone: phone }));
    expect(res.status).toBe(201);
    return {
      id: res.body.data.id as string,
      token: res.body.data.applicationToken as string,
      phone: phone.replace(/\s/g, ''),
    };
  }

  async function addVehicle(
    id: string,
    token: string,
    overrides: Record<string, string> = {},
  ) {
    const details: Record<string, string> = { ...VEHICLE, ...overrides };
    const pending = request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/vehicles`)
      .set('x-application-token', token);
    for (const [key, value] of Object.entries(details)) pending.field(key, value);
    const papers = `${id}:${details.registrationNumber}`;
    const res = await pending
      .attach('file', fileFor(papers, 'vehicle_license', false), 'licence.png')
      .attach('proofOfOwnership', fileFor(papers, 'proof_of_ownership', false), 'ownership.png')
      .attach('roadworthiness', fileFor(papers, 'roadworthiness_certificate', false), 'roadworthiness.png');
    expect(res.status).toBe(201);
    const vehicles = res.body.data.vehicles as Array<{
      id: string;
      registrationNumber: string;
    }>;
    const registrationNumber = (
      overrides.registrationNumber ?? VEHICLE.registrationNumber
    ).toUpperCase();
    return vehicles.find(
      (vehicle) => vehicle.registrationNumber === registrationNumber,
    )!.id;
  }

  // Two applicants never upload byte-identical documents, and the duplicate
  // check treats it as one business applying twice, so each application's
  // fixtures carry its own id.
  function fileFor(id: string, documentType: string, pdf: boolean): Buffer {
    return Buffer.concat([
      pdf ? PDF : PNG,
      Buffer.from(`${id}:${documentType}`),
    ]);
  }

  async function uploadAll(id: string, token: string) {
    for (const documentType of DOCUMENT_TYPES) {
      const pdf = documentType === 'customer_request_letter';
      const res = await request(app.getHttpServer())
        .post(`/auth/onboarding/applications/${id}/documents`)
        .set('x-application-token', token)
        .field('document_type', documentType)
        .attach(
          'file',
          fileFor(id, documentType, pdf),
          pdf ? 'letter.pdf' : 'scan.png',
        );
      expect(res.status).toBe(201);
    }
  }

  async function signIndemnity(id: string, token: string) {
    const agreement = await request(app.getHttpServer()).get(
      '/auth/onboarding/applications/indemnity-agreement',
    );
    expect(agreement.status).toBe(200);
    // The signer must match the application's company name, which differs per test.
    const current = await request(app.getHttpServer())
      .get(`/auth/onboarding/applications/${id}`)
      .set('x-application-token', token);

    const res = await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/indemnity-signature`)
      .set('x-application-token', token)
      .field('signer_name', current.body.data.organization.organizationName)
      .field('template_version', agreement.body.data.version)
      .field('method', 'drawn')
      .attach('file', REAL_PNG, 'signature.png');
    expect(res.status).toBe(201);
  }

  /** A vehicle with its licence, which is what the submit gate counts, and a device for it. */
  async function addVehicleWithLicence(id: string, token: string) {
    const vehicleId = await addVehicle(id, token);
    const devices = await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/device-requests`)
      .set('x-application-token', token)
      .send({ quantity: 1, useCase: 'Tracking the distribution fleet.' });
    expect(devices.status).toBe(201);
    return vehicleId;
  }

  async function verifyBoth(id: string, token: string) {
    for (const [path, channel] of [
      ['email', 'email'],
      ['phone', 'sms'],
    ] as const) {
      const sent = await request(app.getHttpServer())
        .post(`/auth/onboarding/applications/${id}/verify/${path}/send`)
        .set('x-application-token', token);
      expect(sent.status).toBe(201);

      const res = await request(app.getHttpServer())
        .post(`/auth/onboarding/applications/${id}/verify/${path}`)
        .set('x-application-token', token)
        .send({ code: await codeFor(id, channel) });
      expect(res.status).toBe(201);
    }
  }

  it('starts an application and reports every document as missing', async () => {
    const { id, token } = await startApplication('start@arne.com');

    const res = await request(app.getHttpServer())
      .get(`/auth/onboarding/applications/${id}`)
      .set('x-application-token', token);

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('draft');
    expect(res.body.data.organization.organizationPhone).toBe('+2348000000000');
    expect(res.body.data.missingDocuments).toHaveLength(6);
    expect(res.body.data.verification).toEqual({
      emailVerified: false,
      phoneVerified: false,
    });
  });

  // The admin timeline reads the audit trail, so what the applicant does has
  // to be written there or the timeline stays empty.
  it('puts what the applicant did on the admin timeline', async () => {
    const { id, token } = await startApplication('timeline@arne.com');
    await verifyBoth(id, token);
    const accessToken = await systemToken();

    await vi.waitFor(async () => {
      const res = await request(app.getHttpServer())
        .get(`/auth/system/onboarding/applications/${id}/timeline`)
        .set('Authorization', `Bearer ${accessToken}`);
      expect(res.status).toBe(200);
      expect(res.body.data.entries).toEqual([
        expect.objectContaining({ action: 'onboarding.application.created', actor: 'Applicant' }),
        expect.objectContaining({ action: 'onboarding.application.email_verified' }),
        expect.objectContaining({ action: 'onboarding.application.phone_verified' }),
      ]);
    });
  });

  it('lists a draft in the review queue from its first save', async () => {
    const { id } = await startApplication('draft-queue@arne.com');
    const accessToken = await systemToken();
    const ids = async (query: string) => {
      const res = await request(app.getHttpServer())
        .get(`/auth/system/onboarding/applications${query}`)
        .set('Authorization', `Bearer ${accessToken}`);
      expect(res.status).toBe(200);
      return (res.body.data.items as Array<{ id: string }>).map((item) => item.id);
    };

    expect(await ids('')).toContain(id);
    expect(await ids('?status=draft')).toContain(id);

    const summary = await request(app.getHttpServer())
      .get('/auth/system/onboarding/applications/summary')
      .set('Authorization', `Bearer ${accessToken}`);
    const queued = await ids('?limit=100');
    expect(summary.body.data.total).toBe(queued.length);
  });

  it('refuses a queue filter value outside its list', async () => {
    const accessToken = await systemToken();

    for (const [query, field] of [['status=bogus', 'status'], ['applicantType=fleet_provider', 'applicantType']]) {
      const res = await request(app.getHttpServer())
        .get(`/auth/system/onboarding/applications?${query}`)
        .set('Authorization', `Bearer ${accessToken}`);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ status: false, field, statusCode: 400 });
    }
  });

  it('rejects a phone number containing letters', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/onboarding/applications')
      .send(
        applicationPayload({
          businessEmail: 'letters@arne.com',
          organizationPhone: '+234 80 0000 000O',
        }),
      );

    expect(res.status).toBe(400);
    expect(res.body.field).toBe('organizationPhone');
  });

  it('rejects a state that is not Nigerian', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/onboarding/applications')
      .send(
        applicationPayload({ businessEmail: 'state@arne.com', state: 'Texas' }),
      );

    expect(res.status).toBe(400);
    expect(res.body.field).toBe('state');
  });

  it('rejects an LGA that is not in the state', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/onboarding/applications')
      .send(applicationPayload({ businessEmail: 'city@arne.com', lga: 'Ikeja' }));

    expect(res.status).toBe(400);
    expect(res.body.field).toBe('lga');
  });

  it('rejects a street address with no letters', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/onboarding/applications')
      .send(applicationPayload({ businessEmail: 'street@arne.com', streetAddress: '1234' }));

    expect(res.status).toBe(400);
    expect(res.body.field).toBe('streetAddress');
  });

  it('saves an alias state and a lower-case LGA under their canonical names, and the town as typed', async () => {
    const created = await request(app.getHttpServer())
      .post('/auth/onboarding/applications')
      .send(applicationPayload({ businessEmail: 'alias@arne.com', state: 'lagos state', lga: 'ikeja', city: 'Allen' }));
    expect(created.status).toBe(201);

    const res = await request(app.getHttpServer())
      .get(`/auth/onboarding/applications/${created.body.data.id}`)
      .set('x-application-token', created.body.data.applicationToken);

    expect(res.body.data.organization).toMatchObject({ state: 'Lagos', lga: 'Ikeja', city: 'Allen' });
  });

  it('refuses a second live application for the same email', async () => {
    await startApplication('duplicate@arne.com');

    const res = await request(app.getHttpServer())
      .post('/auth/onboarding/applications')
      .send(applicationPayload({ businessEmail: 'duplicate@arne.com' }));

    expect(res.status).toBe(409);
  });

  it('refuses a second company with the same name under another email', async () => {
    await startApplication('samename@arne.com');

    const res = await request(app.getHttpServer())
      .post('/auth/onboarding/applications')
      .send(applicationPayload({ businessEmail: 'other@arne.com', organizationName: 'ARNE LOGISTICS samename limited' }));

    expect(res.status).toBe(409);
    expect(res.body.claimTypes).toEqual(['organization_name']);
  });

  it('reports whether a business email is still free while it is typed', async () => {
    const { id } = await startApplication('typing@arne.com');
    const check = (email: string, applicationId?: string) =>
      request(app.getHttpServer())
        .get('/auth/onboarding/applications/email-availability')
        .query({ email, ...(applicationId && { applicationId }) });

    const taken = await check('Typing@Arne.com');
    const own = await check('typing@arne.com', id);
    const free = await check('nobody-uses-this@arne.com');
    const invalid = await check('not-an-email');

    expect(taken.status).toBe(200);
    expect(taken.body.data).toEqual({ available: false });
    expect(own.body.data).toEqual({ available: true });
    expect(free.body.data).toEqual({ available: true });
    expect(invalid.status).toBe(400);
    expect(invalid.body.field).toBe('businessEmail');
  });

  it('refuses a vehicle without all three papers and saves nothing', async () => {
    const { id, token } = await startApplication('nolicence@arne.com');
    const add = (attach?: Buffer, name = 'licence.png') => {
      const pending = request(app.getHttpServer())
        .post(`/auth/onboarding/applications/${id}/vehicles`)
        .set('x-application-token', token);
      for (const [key, value] of Object.entries(VEHICLE)) pending.field(key, value);
      return attach ? pending.attach('file', attach, name) : pending;
    };

    const missing = await add();
    const noOwnership = await add(fileFor(id, 'vehicle_license', false));
    const noRoadworthiness = await add(fileFor(id, 'vehicle_license', false))
      .attach('proofOfOwnership', fileFor(id, 'proof_of_ownership', false), 'ownership.png');
    const badFile = await add(Buffer.from('not a document'), 'licence.png')
      .attach('proofOfOwnership', fileFor(id, 'proof_of_ownership', false), 'ownership.png')
      .attach('roadworthiness', fileFor(id, 'roadworthiness_certificate', false), 'roadworthiness.png');
    const read = await request(app.getHttpServer())
      .get(`/auth/onboarding/applications/${id}`)
      .set('x-application-token', token);

    expect(missing.status).toBe(400);
    expect(missing.body.field).toBe('vehicleLicense');
    expect(noOwnership.status).toBe(400);
    expect(noOwnership.body.field).toBe('proofOfOwnership');
    expect(noRoadworthiness.body.field).toBe('roadworthiness');
    expect(badFile.status).toBe(400);
    expect(read.body.data.vehicles).toHaveLength(0);
  });

  it('files the three papers against the vehicle they came with', async () => {
    const { id, token } = await startApplication('withlicence@arne.com');
    const vehicleId = await addVehicle(id, token);
    const read = await request(app.getHttpServer())
      .get(`/auth/onboarding/applications/${id}`)
      .set('x-application-token', token);

    const filed = read.body.data.documents
      .filter((document: { vehicleId: string }) => document.vehicleId === vehicleId)
      .map((document: { documentType: string }) => document.documentType)
      .sort();
    expect(filed).toEqual(['proof_of_ownership', 'roadworthiness_certificate', 'vehicle_license']);
  });

  it('refuses to read an application with the wrong token', async () => {
    const { id } = await startApplication('wrongtoken@arne.com');

    const res = await request(app.getHttpServer())
      .get(`/auth/onboarding/applications/${id}`)
      .set('x-application-token', 'not-the-token');

    expect(res.status).toBe(404);
  });

  it('requires the application token', async () => {
    const { id } = await startApplication('notoken@arne.com');

    const res = await request(app.getHttpServer()).get(
      `/auth/onboarding/applications/${id}`,
    );

    expect(res.status).toBe(401);
  });

  it('rejects a document whose contents are not a permitted format', async () => {
    const { id, token } = await startApplication('badfile@arne.com');

    const res = await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/documents`)
      .set('x-application-token', token)
      .field('document_type', 'utility_bill')
      .attach('file', Buffer.from('PKnot-a-document'), 'bill.pdf');

    expect(res.status).toBe(400);
  });

  it('requires the customer request letter to be a PDF', async () => {
    const { id, token } = await startApplication('letterpdf@arne.com');

    const res = await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/documents`)
      .set('x-application-token', token)
      .field('document_type', 'customer_request_letter')
      .attach('file', PNG, 'letter.png');

    expect(res.status).toBe(400);
  });

  it('replaces a document type on re-upload rather than accumulating', async () => {
    const { id, token } = await startApplication('replace@arne.com');

    for (const name of ['first.png', 'second.png']) {
      const res = await request(app.getHttpServer())
        .post(`/auth/onboarding/applications/${id}/documents`)
        .set('x-application-token', token)
        .field('document_type', 'utility_bill')
        .attach('file', PNG, name);
      expect(res.status).toBe(201);
    }

    const res = await request(app.getHttpServer())
      .get(`/auth/onboarding/applications/${id}`)
      .set('x-application-token', token);

    expect(res.body.data.documents).toHaveLength(1);
    expect(res.body.data.documents[0].documentName).toBe('second.png');
  });

  it('refuses a wrong verification code and accepts the right one', async () => {
    const { id, token } = await startApplication('otp@arne.com');

    await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/verify/email/send`)
      .set('x-application-token', token);

    const wrong = await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/verify/email`)
      .set('x-application-token', token)
      .send({ code: '000000' });
    expect([400]).toContain(wrong.status);

    const right = await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/verify/email`)
      .set('x-application-token', token)
      .send({ code: await codeFor(id, 'email') });

    expect(right.status).toBe(201);
    expect(right.body.data.verification.emailVerified).toBe(true);
  });

  it('sends the onboarding SMS through the platform sender', async () => {
    const { id, token, phone } = await startApplication('smsbill@arne.com');

    const res = await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/verify/phone/send`)
      .set('x-application-token', token);

    expect(res.status).toBe(201);
    const sent = sentCodes.at(-1);
    expect(sent?.channel).toBe('sms');
    expect(sent?.to).toBe(phone);
    expect(sent?.body).toContain('FleetPro verification code');
  });

  it('masks the destination it sent a code to', async () => {
    const { id, token } = await startApplication('masked@arne.com');

    const res = await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/verify/email/send`)
      .set('x-application-token', token);

    expect(res.status).toBe(201);
    expect(res.body.data.destination).toBe('ma****@arne.com');
    expect(res.body.data.expiresInSeconds).toBe(600);
  });

  it('rate limits a resend requested within the cooldown', async () => {
    const { id, token } = await startApplication('cooldown@arne.com');

    const first = await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/verify/email/send`)
      .set('x-application-token', token);
    expect(first.status).toBe(201);

    const second = await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/verify/email/send`)
      .set('x-application-token', token);
    expect(second.status).toBe(429);
    expect(second.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(first.body.data.resendAfterSeconds).toBe(60);
  });

  it('clears email verification when the email is changed', async () => {
    const { id, token } = await startApplication('changed@arne.com');

    await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/verify/email/send`)
      .set('x-application-token', token);
    await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/verify/email`)
      .set('x-application-token', token)
      .send({ code: await codeFor(id, 'email') });

    const res = await request(app.getHttpServer())
      .patch(`/auth/onboarding/applications/${id}`)
      .set('x-application-token', token)
      .send(applicationPayload({ businessEmail: 'changed-again@arne.com' }));

    expect(res.status).toBe(200);
    expect(res.body.data.verification.emailVerified).toBe(false);
  });

  it('refuses submission until verification and documents are complete', async () => {
    const { id, token } = await startApplication('incomplete@arne.com');

    const res = await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/submit`)
      .set('x-application-token', token);

    expect(res.status).toBe(400);
    expect(res.body.missingDocuments).toHaveLength(6);
    expect(res.body.vehicleCount).toBe(0);
    expect(res.body.indemnitySigned).toBe(false);
    expect(res.body.emailVerified).toBe(false);
    expect(res.body.phoneVerified).toBe(false);
  });

  it('refuses an indemnity signed with a company name one letter short', async () => {
    const { id, token } = await startApplication('shortname@arne.com');
    const agreement = await request(app.getHttpServer()).get(
      '/auth/onboarding/applications/indemnity-agreement',
    );
    const current = await request(app.getHttpServer())
      .get(`/auth/onboarding/applications/${id}`)
      .set('x-application-token', token);
    const organizationName: string = current.body.data.organization.organizationName;

    const res = await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/indemnity-signature`)
      .set('x-application-token', token)
      .field('signer_name', organizationName.slice(0, -1))
      .field('template_version', agreement.body.data.version)
      .field('method', 'drawn')
      .attach('file', REAL_PNG, 'signature.png');

    expect(res.status).toBe(400);
    expect(res.body.field).toBe('signer_name');
    expect(res.body.message).toContain(`"${organizationName}"`);
  });

  it('submits a complete application and reports the review timeline', async () => {
    const { id, token } = await startApplication('complete@arne.com');
    await uploadAll(id, token);
    await addVehicleWithLicence(id, token);
    await signIndemnity(id, token);
    await verifyBoth(id, token);

    const submitted = await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/submit`)
      .set('x-application-token', token);
    expect(submitted.status).toBe(201);
    // The checks run behind a queue, so submit answers before a provider is
    // asked: no registry provider is configured here, and an unanswered check
    // is retried rather than turned into an approval or a rejection.
    expect(submitted.body.data.automatedDecision).toBe('in_progress');
    expect(submitted.body.data.status).toBe('submitted');

    const status = await request(app.getHttpServer())
      .get(`/auth/onboarding/applications/${id}/status`)
      .set('x-application-token', token);

    expect(status.status).toBe(200);
    expect(status.body.data.applicationStatus).toBe('submitted');
    expect(status.body.data.timeline).toHaveLength(4);
    expect(status.body.data.timeline[2].complete).toBe(true);
    expect(status.body.data.timeline[3].inProgress).toBe(true);
  });

  it('refuses edits once the application is submitted', async () => {
    const { id, token } = await startApplication('locked@arne.com');
    await uploadAll(id, token);
    await addVehicleWithLicence(id, token);
    await signIndemnity(id, token);
    await verifyBoth(id, token);
    await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/submit`)
      .set('x-application-token', token);

    const res = await request(app.getHttpServer())
      .patch(`/auth/onboarding/applications/${id}`)
      .set('x-application-token', token)
      .send(applicationPayload({ businessEmail: 'locked@arne.com', city: 'Kuje' }));

    expect(res.status).toBe(409);
  });

  it('hides the review queue from a caller who is not a platform admin', async () => {
    const res = await request(app.getHttpServer()).get(
      '/auth/system/onboarding/applications',
    );

    expect(res.status).toBe(401);
  });

  it('approves a submitted application, creating a tenant and automatically opening payment when inventory is available', async () => {
    const { id, token } = await startApplication('approve@arne.com');
    await uploadAll(id, token);
    await addVehicleWithLicence(id, token);
    await signIndemnity(id, token);
    await verifyBoth(id, token);
    await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/submit`)
      .set('x-application-token', token);

    const accessToken = await systemToken();

    const queue = await request(app.getHttpServer())
      .get('/auth/system/onboarding/applications?status=submitted')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(queue.status).toBe(200);
    expect(
      (queue.body.data.items as Array<{ id: string }>).some(
        (item) => item.id === id,
      ),
    ).toBe(true);

    const detail = await request(app.getHttpServer())
      .get(`/auth/system/onboarding/applications/${id}`)
      .set('Authorization', `Bearer ${accessToken}`);
    expect(detail.status).toBe(200);
    // Six application documents, the vehicle's three papers and the signed indemnity form.
    expect(detail.body.data.documents).toHaveLength(10);

    const approved = await request(app.getHttpServer())
      .post(`/auth/system/onboarding/applications/${id}/approve`)
      .set('Authorization', `Bearer ${accessToken}`);

    expect(approved.status).toBe(201);
    expect(approved.body.data.status).toBe('approved');
    expect(approved.body.data.tenantId).toBeTypeOf('string');
    expect(approved.body.data.bootstrapRole).toBe('ENTERPRISE_ADMIN');
    // No setup link yet. The account is created when an installation is
    // booked, which is the first moment there is anything to log in and see.
    expect(approved.body.data.stage).toBe('payment');
    expect(approved.body.data.setupLinkEmail).toBeUndefined();
  });

  it('rejects an application with a reason the applicant can read back', async () => {
    const { id, token } = await startApplication('reject@arne.com');
    await uploadAll(id, token);
    await addVehicleWithLicence(id, token);
    await signIndemnity(id, token);
    await verifyBoth(id, token);
    await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/submit`)
      .set('x-application-token', token);

    const accessToken = await systemToken();

    const noReason = await request(app.getHttpServer())
      .post(`/auth/system/onboarding/applications/${id}/reject`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({});
    expect(noReason.status).toBe(400);

    const rejected = await request(app.getHttpServer())
      .post(`/auth/system/onboarding/applications/${id}/reject`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ reason: 'CAC document does not match the business name' });
    expect(rejected.status).toBe(201);

    const status = await request(app.getHttpServer())
      .get(`/auth/onboarding/applications/${id}/status`)
      .set('x-application-token', token);

    expect(status.body.data.applicationStatus).toBe('rejected');
    expect(status.body.data.decisionReason).toBe(
      'CAC document does not match the business name',
    );
  });

  it('sends an application back for changes and invalidates the old token', async () => {
    const { id, token } = await startApplication('changes@arne.com');
    await uploadAll(id, token);
    await addVehicleWithLicence(id, token);
    await signIndemnity(id, token);
    await verifyBoth(id, token);
    await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/submit`)
      .set('x-application-token', token);

    const accessToken = await systemToken();
    const res = await request(app.getHttpServer())
      .post(`/auth/system/onboarding/applications/${id}/request-changes`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ reason: 'Utility bill is older than three months' });

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('changes_requested');

    // The resume link carries a freshly minted token, so the one the applicant
    // was using stops working.
    const stale = await request(app.getHttpServer())
      .get(`/auth/onboarding/applications/${id}`)
      .set('x-application-token', token);
    expect(stale.status).toBe(404);
  });

  it('refuses to approve while a document is rejected', async () => {
    const { id, token } = await startApplication('docreject@arne.com');
    await uploadAll(id, token);
    await addVehicleWithLicence(id, token);
    await signIndemnity(id, token);
    await verifyBoth(id, token);
    await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/submit`)
      .set('x-application-token', token);

    const accessToken = await systemToken();
    const detail = await request(app.getHttpServer())
      .get(`/auth/system/onboarding/applications/${id}`)
      .set('Authorization', `Bearer ${accessToken}`);
    const documentId = detail.body.data.documents[0].id as string;

    const rejectedDocument = await request(app.getHttpServer())
      .patch(
        `/auth/system/onboarding/applications/${id}/documents/${documentId}/reject`,
      )
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ reason: 'Unreadable scan' });
    expect(rejectedDocument.status).toBe(200);

    const approve = await request(app.getHttpServer())
      .post(`/auth/system/onboarding/applications/${id}/approve`)
      .set('Authorization', `Bearer ${accessToken}`);

    expect(approve.status).toBe(400);
  });

  it('resends the setup link only for an approved application', async () => {
    const { id, token } = await startApplication('resend@arne.com');
    const accessToken = await systemToken();

    const tooEarly = await request(app.getHttpServer())
      .post(`/auth/system/onboarding/applications/${id}/setup-link/resend`)
      .set('Authorization', `Bearer ${accessToken}`);
    expect(tooEarly.status).toBe(409);

    await uploadAll(id, token);
    await addVehicleWithLicence(id, token);
    await signIndemnity(id, token);
    await verifyBoth(id, token);
    await request(app.getHttpServer())
      .post(`/auth/onboarding/applications/${id}/submit`)
      .set('x-application-token', token);
    await request(app.getHttpServer())
      .post(`/auth/system/onboarding/applications/${id}/approve`)
      .set('Authorization', `Bearer ${accessToken}`);

    const resent = await request(app.getHttpServer())
      .post(`/auth/system/onboarding/applications/${id}/setup-link/resend`)
      .set('Authorization', `Bearer ${accessToken}`);

    expect(resent.status).toBe(201);
    expect(resent.body.data.setupLinkEmail).toBe('resend@arne.com');
    expect(resent.body.data.setupLinkExpiresAt).toBeTypeOf('string');
  });

  it('refuses to mark an application provisioned before it reaches provisioning', async () => {
    const { id } = await startApplication('early-provision@arne.com');

    const res = await request(app.getHttpServer())
      .post(`/auth/system/onboarding/applications/${id}/provisioned`)
      .set('Authorization', `Bearer ${await systemToken()}`);

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/cannot be marked provisioned/);
  });

  it('refuses a payment review when no payment is in mismatch', async () => {
    const { id } = await startApplication('no-mismatch@arne.com');

    const res = await request(app.getHttpServer())
      .post(`/auth/system/onboarding/applications/${id}/payment/review`)
      .set('Authorization', `Bearer ${await systemToken()}`)
      .send({ outcome: 'resolved', note: 'Looked into it' });

    expect(res.status).toBe(409);
  });

  it('answers 401 when the signed-in admin no longer exists', async () => {
    const res = await request(app.getHttpServer())
      .get('/auth/system/onboarding/applications')
      .set('Authorization', `Bearer ${await ghostToken('system', 'SUPER_ADMIN')}`);

    expect(res.status).toBe(401);
  });

  it('answers 401 on the installation routes for a bad token or a missing account', async () => {
    const ghost = await ghostToken('tenant-ghost', 'OWNER_OPERATOR');
    for (const [method, path] of [
      ['get', '/auth/installation/status'],
      ['post', '/auth/installation/confirm'],
    ] as const) {
      for (const token of ['not-a-token', ghost]) {
        const res = await request(app.getHttpServer())
          [method](path)
          .set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(401);
      }
    }
  });

  async function ghostToken(tenantId: string, role: string): Promise<string> {
    const { TOKEN_SERVICE } = await import('../../../apps/auth/src/contexts/auth/session');
    const { AuthUser } = await import(
      '../../../apps/auth/src/contexts/auth/session/domain/entities/auth-user.entity'
    );
    const tokens = app.get<{ issueAccessToken(user: unknown): string }>(TOKEN_SERVICE);
    return tokens.issueAccessToken(
      AuthUser.create({ id: 'ghost-user', email: 'ghost@truckmoov.com', role, tenantId }),
    );
  }
});
