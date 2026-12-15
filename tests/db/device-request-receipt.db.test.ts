import { randomUUID } from 'node:crypto';
import { MikroORM } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAuthOrm } from '../../apps/auth/src/contexts/auth/session/infrastructure/persistence/auth-orm';
import { MikroDeviceSetupRequestRepository } from '../../apps/auth/src/mikro-device-setup-request.repository';
import { DeviceSetupRequestRecordSchema } from '../../apps/fleet/src/contexts/fleet/shared/infrastructure/persistence/assets.records';
import { dbEnabled, getConfig } from './helper';

describe.skipIf(!dbEnabled)('device request receipt claims', () => {
  const dbName = 'tm_device_receipt_' + randomUUID().slice(0, 8);
  let bootstrap: MikroORM;
  let auth: Awaited<ReturnType<typeof getAuthOrm>>;
  let fleet: MikroORM;
  let repo: MikroDeviceSetupRequestRepository;
  let seq = 0;
  const insert = async (receiptAt: string | null) => {
    const id = randomUUID();
    await auth.em.getConnection().execute(`insert into fleet_device_setup_requests (id,tenant_id,requesting_email,reference_number,manufacturer,model,
      quantity,sim_required,use_case,status,timeline,receipt_sent_at,created_at,updated_at)
      values (?,'tenant-1','ops@acme.test',?,'CNCOTE','TK003',2,false,'Fleet tracking','under_review','[]'::jsonb,?::timestamptz,now(),now())`,
    [id, `DVR-${String(++seq).padStart(6, '0')}`, receiptAt]);
    return id;
  };

  beforeAll(async () => {
    bootstrap = await MikroORM.init({ ...getConfig(), entities: [DeviceSetupRequestRecordSchema] });
    await bootstrap.em.getConnection().execute(`create database ${dbName}`);
    const db = { ...getConfig(), dbName };
    auth = await getAuthOrm(db);
    fleet = await MikroORM.init({ ...db, entities: [DeviceSetupRequestRecordSchema] });
    await fleet.schema.createSchema();
    repo = new MikroDeviceSetupRequestRepository({ db, persistence: { backend: 'mikro-orm' } } as never, {} as never);
  });

  afterAll(async () => {
    await auth?.close();
    await fleet?.close();
    if (bootstrap) {
      await bootstrap.em.getConnection().execute(`drop database if exists ${dbName}`);
      await bootstrap.close();
    }
  });

  it('claims each request once', async () => {
    const fresh = await insert(null);
    await insert('2026-01-01T00:00:00Z');
    const claimed = await repo.claimForReceipt();
    expect(claimed.map((r) => r.id)).toEqual([fresh]);
    expect(claimed[0]).toMatchObject({ requester: 'ops@acme.test', requestingEmail: 'ops@acme.test', quantity: 2, model: 'TK003' });
    expect(await repo.claimForReceipt()).toEqual([]);
  });
});
