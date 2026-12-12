import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MikroORM } from '@mikro-orm/postgresql';
import type { AppConfigService } from '@shared/config';
import { MikroKycVerificationRepository } from '@auth/kyc/infrastructure/persistence/mikro-kyc-verification.repository';
import { dbEnabled, getConfig, getOrm } from './helper';

type Row = Record<string, unknown>;

describe.skipIf(!dbEnabled)('kyc verifications on real postgres', () => {
  let orm: MikroORM;
  let repository: MikroKycVerificationRepository;
  const verified: string[] = [];

  const query = (sql: string, params: unknown[] = []) =>
    orm.em.getConnection().execute(sql, params) as Promise<Row[]>;

  const usableRow = async (now: Date) => {
    const id = randomUUID();
    const created = await repository.create(
      {
        id,
        idempotencyKey: `key-${id}`,
        subjectType: 'onboarding_application',
        subjectId: `application-${id}`,
        checks: ['identity'],
        contactFullName: 'Ada Obi',
        identificationType: 'nin',
        identificationNumber: '12345678901',
      },
      now,
    );
    verified.push(created.id);
    return created;
  };

  beforeAll(async () => {
    orm = await getOrm();
    repository = new MikroKycVerificationRepository({
      db: getConfig(),
    } as unknown as AppConfigService);
  });

  afterAll(async () => {
    if (verified.length > 0) {
      await query(`delete from kyc_verification_results where verification_id = any(?)`, [
        `{${verified.join(',')}}`,
      ]);
      await query(`delete from kyc_verifications where id = any(?)`, [
        `{${verified.join(',')}}`,
      ]);
    }
    await orm?.close();
  });

  it('applies the migration down and up again without losing the schema', async () => {
    const { Migration20261208120000 } = await import(
      '../../apps/auth/src/migrations/Migration20261208120000'
    );
    const migration = new Migration20261208120000(
      orm.em.getDriver(),
      orm.config as never,
    ) as unknown as { up(): Promise<void>; down(): Promise<void>; getQueries(): string[] };

    await migration.down();
    for (const sql of migration.getQueries()) await query(sql);
    expect(
      await query(
        `select 1 from information_schema.tables where table_schema = 'public' and table_name = 'kyc_verifications'`,
      ),
    ).toHaveLength(0);

    await migration.up();
    for (const sql of migration.getQueries()) await query(sql);
    expect(
      await query(
        `select 1 from information_schema.tables where table_schema = 'public' and table_name = 'kyc_verification_results'`,
      ),
    ).toHaveLength(1);
  });

  it('round-trips a verification and its results through the raw SQL', async () => {
    const now = new Date('2026-12-08T10:00:00Z');
    const created = await usableRow(now);

    expect(created).toMatchObject({
      state: 'queued',
      attempts: 0,
      identificationNumber: { value: '12345678901', source: 'form' },
    });

    const [claimed] = await repository.claimDue(now, 10, 30_000);
    expect(claimed.id).toBe(created.id);
    expect(claimed.attempts).toBe(1);
    const lease = claimed.leaseUntil!;

    await repository.update(
      claimed.id,
      { state: 'checking', nextAttemptAt: null },
      now,
      lease,
    );
    expect(
      await repository.saveResults(
        [
          {
            id: randomUUID(),
            verificationId: created.id,
            check: 'identity',
            verdict: 'match',
            provider: 'qoreid',
            reference: '12345678901',
            summary: 'The registry confirmed the detail.',
            failureReason: null,
            checkedAt: now,
          },
        ],
        lease,
      ),
    ).toBe(true);

    expect(await repository.resultsFor(created.id)).toHaveLength(1);
    expect(await repository.saveFinal(created.id, 'passed', now, lease)).toBe(true);
    expect(await repository.saveFinal(created.id, 'failed', now, lease)).toBe(false);
    expect(await repository.markDelivered(created.id, now, lease)).toBe(true);

    const stored = await repository.findById(created.id);
    expect(stored).toMatchObject({ state: 'passed', deliveredAt: now });
  });

  it('refuses a second live verification for one subject, and a stale runner cannot write', async () => {
    const now = new Date('2026-12-08T11:30:00Z');
    const subjectId = `application-${randomUUID()}`;
    const insert = (em: typeof orm.em, key: string) =>
      em.execute<Row[]>(
        `insert into kyc_verifications
           (id, subject_type, subject_id, idempotency_key, checks, state, created_at, updated_at)
         values (?, 'onboarding_application', ?, ?, '[]'::jsonb, 'queued', ?, ?)
         returning id`,
        [randomUUID(), subjectId, key, now, now],
      );

    const left = orm.em.fork();
    const right = orm.em.fork();
    const outcomes = await Promise.allSettled([
      insert(left, `left-${subjectId}`),
      insert(right, `right-${subjectId}`),
    ]);

    // One insert wins; the live-subject index refuses the other.
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const failure = outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult;
    expect(String(failure.reason)).toMatch(/23505|duplicate key/);

    const [row] = await query(
      `select id, lease_until from kyc_verifications where subject_id = ?`,
      [subjectId],
    );
    verified.push(String(row.id));

    // A runner whose lease has been taken over writes nothing.
    await query(`update kyc_verifications set lease_until = ? where id = ?`, [
      new Date(now.getTime() + 60_000),
      row.id,
    ]);
    expect(await repository.saveFinal(String(row.id), 'failed', now, now)).toBe(false);
    expect(await repository.markDelivered(String(row.id), now, now)).toBe(false);
    expect(await repository.resultsFor(String(row.id))).toEqual([]);
  });

  it('gives two open transactions different rows under skip locked', async () => {
    const now = new Date('2026-12-08T11:00:00Z');
    const first = await usableRow(now);
    const second = await usableRow(now);

    const left = orm.em.fork();
    const right = orm.em.fork();
    // em.execute, not connection.execute: only the EM carries the open transaction.
    const claim = (em: typeof left) =>
      em.execute<Row[]>(
        `select id from kyc_verifications
         where state = 'queued' and id = any(?)
         order by created_at limit 1 for update skip locked`,
        [`{${first.id},${second.id}}`],
      );

    await left.begin();
    await right.begin();
    try {
      const [a] = await claim(left);
      // The right transaction would block on a plain FOR UPDATE; skip locked steps over it.
      const [b] = await claim(right);
      expect(a.id).not.toBe(b.id);
    } finally {
      await left.commit();
      await right.commit();
    }
  });
});
