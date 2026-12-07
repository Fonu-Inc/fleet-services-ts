import { describe, expect, it } from "vitest";
import type { KycAuditLog } from "@auth/kyc/domain/kyc-audit";
import { InMemoryKycAuditRepository } from "@auth/kyc/infrastructure/persistence/in-memory-kyc-audit.repository";
import { Migration20261206120000 } from "../../../apps/auth/src/migrations/Migration20261206120000";

const log: KycAuditLog = {
  verificationId: null,
  subjectType: null,
  subjectId: null,
  check: "cac_registration",
  provider: "qoreid",
  outcome: "answered",
  verdict: "match",
  providerReference: "*****4567",
  latencyMs: 12,
  reason: null,
  event: "call",
};

describe("In-memory audit trail", () => {
  it("keeps every row it is given, in order", async () => {
    const repository = new InMemoryKycAuditRepository();

    await repository.append(log);
    await repository.append({ ...log, provider: "dojah", outcome: "skipped", verdict: null });

    expect(repository.entries).toHaveLength(2);
    expect(repository.entries.map((entry) => entry.provider)).toEqual(["qoreid", "dojah"]);
  });

  it("stamps an id and a time the caller cannot choose", async () => {
    const repository = new InMemoryKycAuditRepository();

    await repository.append(log);

    expect(repository.entries[0].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(repository.entries[0].createdAt).toBeInstanceOf(Date);
  });

  it("stores a copy, so a later change to the object cannot rewrite a row", async () => {
    const repository = new InMemoryKycAuditRepository();
    const mutable = { ...log };

    await repository.append(mutable);
    mutable.provider = "someone-else";

    expect(repository.entries[0].provider).toBe("qoreid");
  });

  it("offers no way to change or remove a row", () => {
    const repository = new InMemoryKycAuditRepository();

    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(repository)).sort()).toEqual([
      "append",
      "constructor",
    ]);
  });
});

describe("kyc_audit migration", () => {
  async function sql(): Promise<string[]> {
    const migration = new Migration20261206120000(null as never, null as never);
    await migration.up();
    return migration.getQueries().map(String);
  }

  it("creates the table with the trail's columns", async () => {
    const statements = (await sql()).join("\n");

    expect(statements).toContain("create table if not exists kyc_audit");
    for (const column of [
      "id uuid primary key",
      "created_at timestamptz not null default now()",
      "verification_id varchar(64) null",
      "subject_type varchar(32) null",
      "subject_id varchar(64) null",
      "check_name varchar(32) null",
      "provider varchar(32) not null",
      "outcome varchar(16) not null",
      "verdict varchar(16) null",
      "provider_reference varchar(64) null",
      "latency_ms integer null",
      "reason varchar(500) null",
      "event varchar(16) not null",
    ]) {
      expect(statements).toContain(column);
    }
  });

  it("refuses UPDATE and DELETE in the database, not only in the code", async () => {
    const statements = (await sql()).join("\n");

    expect(statements).toContain("raise exception 'kyc_audit is append-only'");
    expect(statements).toContain("before update or delete on kyc_audit");
    expect(statements).toContain("for each row execute function kyc_audit_append_only()");
  });

  it("refuses TRUNCATE, which a row-level trigger would not see", async () => {
    const statements = (await sql()).join("\n");

    // TRUNCATE does not fire row triggers: without its own statement-level
    // trigger the whole trail can be emptied in one statement.
    expect(statements).toContain("before truncate on kyc_audit");
    expect(statements).toContain("for each statement execute function kyc_audit_append_only()");
  });

  it("constrains the enumerated columns to the values the code writes", async () => {
    const statements = (await sql()).join("\n");

    expect(statements).toContain("kyc_audit_event_check");
    expect(statements).toContain("check (event in ('call', 'switch'))");
    expect(statements).toContain("kyc_audit_outcome_check");
    expect(statements).toContain("check (outcome in ('answered', 'failed', 'skipped'))");
    expect(statements).toContain("kyc_audit_verdict_check");
    expect(statements).toContain(
      "check (verdict is null or verdict in ('match', 'mismatch', 'not_found', 'unavailable'))",
    );
    expect(statements).toContain("kyc_audit_latency_check");
    expect(statements).toContain("check (latency_ms is null or latency_ms >= 0)");
  });

  it("drops the trigger and the function with the table", async () => {
    const migration = new Migration20261206120000(null as never, null as never);
    await migration.up();
    await migration.down();
    const statements = migration.getQueries().map(String).join("\n");

    expect(statements).toContain("drop trigger if exists kyc_audit_no_truncate on kyc_audit");
    expect(statements).toContain("drop trigger if exists kyc_audit_no_change on kyc_audit");
    expect(statements).toContain("drop function if exists kyc_audit_append_only()");
    expect(statements).toContain("drop table if exists kyc_audit");
  });

  it("has no column for a vendor payload, a photo or a full identifier", async () => {
    const statements = (await sql()).join("\n").toLowerCase();

    for (const forbidden of ["payload", "photo", "date_of_birth", "raw_", "response"]) {
      expect(statements).not.toContain(`${forbidden} varchar`);
      expect(statements).not.toContain(`${forbidden} json`);
      expect(statements).not.toContain(`${forbidden} text`);
    }
  });
});
