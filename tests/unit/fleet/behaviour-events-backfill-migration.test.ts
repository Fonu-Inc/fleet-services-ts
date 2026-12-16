import { describe, expect, it } from "vitest";
import { Migration20261231171000 } from "../../../apps/fleet/src/migrations/Migration20261231171000";

function queries(): string[] {
  const migration = new Migration20261231171000(null as never, null as never);
  void migration.up();
  return migration.getQueries().map((query) => String(query));
}

describe("behaviour events backfilled from violations", () => {
  it("adds one medium event per vehicle, type and moment for the four driving types, crediting driver then owner", () => {
    const [sql] = queries();
    expect(queries()).toHaveLength(1);
    expect(sql).toContain('insert into "fleet_driver_behavior_events"');
    expect(sql).toContain("in ('harsh_braking', 'harsh_acceleration', 'harsh_cornering', 'overspeeding')");
    expect(sql).not.toContain("restricted_hours");
    expect(sql).toContain("'medium'");
    expect(sql).toContain('coalesce(fv."assigned_driver_id", fv."owner_operator_id")');
    expect(sql).toContain('distinct on (vi."tenant_id", vi."vehicle_id", vi."type", vi."occurred_at")');
  });

  it("skips a violation that already has its event, so a re-run adds nothing", () => {
    const [sql] = queries();
    expect(sql).toContain("not exists");
    expect(sql).toContain('e."vehicle_id" = x.vehicle_id and e."type" = x.type and e."occurred_at" = x.occurred_at');
  });
});
