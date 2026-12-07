import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbEnabled, getOrm } from "./helper";

/**
 * The rule the in-memory repository can only promise is enforced here by the
 * database: a row of the trail cannot be changed or removed, whoever asks.
 *
 * Skipped when no test database is configured, like the rest of tests/db.
 */
describe.skipIf(!dbEnabled)("kyc_audit is append-only (db)", () => {
  let orm: Awaited<ReturnType<typeof getOrm>>;

  beforeAll(async () => {
    orm = await getOrm();
  });

  afterAll(async () => {
    await orm?.close();
  });

  it("keeps the insert and refuses both an update and a delete", async () => {
    const connection = orm.em.getConnection();
    const id = randomUUID();

    await connection.execute(
      `insert into kyc_audit (id, provider, outcome, event) values (?,?,?,?)`,
      [id, "qoreid", "answered", "call"],
    );

    await expect(
      connection.execute(`update kyc_audit set reason = ? where id = ?`, ["tampered", id]),
    ).rejects.toThrow(/append-only/);

    await expect(
      connection.execute(`delete from kyc_audit where id = ?`, [id]),
    ).rejects.toThrow(/append-only/);

    const [row] = await connection.execute<{ reason: string | null }[]>(
      `select reason from kyc_audit where id = ?`,
      [id],
    );
    expect(row.reason).toBeNull();
  });

  it("refuses a truncate, which no row trigger would see", async () => {
    const connection = orm.em.getConnection();

    await expect(connection.execute(`truncate table kyc_audit`)).rejects.toThrow(
      /append-only/,
    );
  });

  it("rejects an event or outcome the code cannot produce", async () => {
    const connection = orm.em.getConnection();

    await expect(
      connection.execute(
        `insert into kyc_audit (id, provider, outcome, event) values (?,?,?,?)`,
        [randomUUID(), "qoreid", "answered", "deleted"],
      ),
    ).rejects.toThrow(/kyc_audit_event_check/);

    await expect(
      connection.execute(
        `insert into kyc_audit (id, provider, outcome, event) values (?,?,?,?)`,
        [randomUUID(), "qoreid", "maybe", "call"],
      ),
    ).rejects.toThrow(/kyc_audit_outcome_check/);
  });
});
