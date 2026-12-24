import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const DOC = { key: 'k', fileName: 'id.jpg', mimeType: 'image/jpeg', size: 1, uploadedAt: '2026-12-23T00:00:00.000Z' };
const COMMON = { state: 'Lagos', city: 'Ikeja' };
const RECORDS = {
  installer: {
    fields: { ...COMMON, firstName: 'A', lastName: 'B', email: 'a@x.ng', phoneNumber: '1', lga: 'Ikeja', serviceAreas: ['Ikeja'], capabilities: ['c'], workingDays: ['mon'], timeSlots: ['t'], idType: 'nin', idNumber: '12345678901' },
    documents: { id_copy: DOC },
  },
  partner: {
    fields: { ...COMMON, companyName: 'A', contactFirstName: 'A', contactLastName: 'B', companyEmail: 'a@x.ng', companyPhone: '1', address: 'x', cacNumber: 'RC1234', contactIdType: 'nin', contactIdNumber: '12345678901' },
    documents: { certificate_of_incorporation: DOC, proof_of_address: DOC, contact_id: DOC },
  },
};

/** The portals mark the refused field, so it has to survive the way out, in the app as it runs. */
describe('KYC refusals name their field over HTTP', () => {
  let app: INestApplication;
  const env = { ...process.env };

  beforeAll(async () => {
    Object.assign(process.env, { PERSISTENCE_BACKEND: 'in-memory', SMS_TRANSPORT: 'null', PORTAL_ENFORCEMENT: 'log', PERMISSION_ENFORCEMENT: 'log' });
    vi.resetModules();
    const { AppModule } = await import('../../../apps/auth/src/app.module');
    const { KycService } = await import('../../../apps/auth/src/contexts/device-partner/application/kyc.service');
    const { InstallerKycUseCases } = await import('../../../apps/auth/src/contexts/device-partner/application/installer-kyc.use-cases');
    const { PartnerPortalUseCases } = await import('../../../apps/auth/src/contexts/device-partner/application/partner-portal.use-cases');
    const { DevicePartnerRepository } = await import('../../../apps/auth/src/contexts/device-partner/infrastructure/device-partner.repository');
    app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
    app.setGlobalPrefix('auth');
    await app.listen(0, '127.0.0.1');

    // Partners need Postgres; only the stored record and who signs in are stood in for.
    const repo = app.get(DevicePartnerRepository, { strict: false });
    vi.spyOn(repo, 'kyc').mockImplementation(async (subjectType, subjectId) => ({
      subjectType, subjectId, status: 'in_progress', ...RECORDS[subjectType], submittedAt: null, verifiedAt: null,
      decisionReason: null, checks: [], decidedBy: null, decidedAt: null, updatedAt: new Date(),
    }));
    vi.spyOn(repo, 'kycIdNumberInUse').mockResolvedValue(false);
    const kyc = app.get(KycService, { strict: false });
    vi.spyOn(app.get(InstallerKycUseCases, { strict: false }), 'submit').mockImplementation(() => kyc.submit('installer', 'i1') as never);
    vi.spyOn(app.get(PartnerPortalUseCases, { strict: false }), 'submitKyc').mockImplementation(() => kyc.submit('partner', 'p1') as never);
  });
  afterAll(async () => { await app?.close(); process.env = env; });

  it.each(['/auth/installer/kyc/submit', '/auth/installer/partner/kyc/submit'])('%s answers 400 with field liveness', async (path) => {
    const answer = await request(app.getHttpServer()).post(path).set('Authorization', 'Bearer x').send({});
    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({ field: 'liveness', message: 'Complete the liveness check before you submit.' });
  });
});
