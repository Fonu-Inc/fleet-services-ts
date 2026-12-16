import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { MikroORM } from "@mikro-orm/postgresql";
import { DeviceRecordSchema } from "../../apps/fleet/src/contexts/fleet/shared/infrastructure/persistence/fleet-orm";
import { IngestLicenceReader } from "../../apps/auth/src/ingest-licence.reader";
import { dbEnabled, getConfig, getOrm } from "./helper";

describe.skipIf(!dbEnabled)("ingest licence snapshot on real postgres", () => {
  let orm: MikroORM;
  const config = { db: dbEnabled ? getConfig() : (undefined as never), persistence: { backend: "mikro-orm" } } as never;
  const reader = new IngestLicenceReader(config);
  const run = (sql: string, params: unknown[] = []) => orm.em.getConnection().execute(sql, params);
  const today = "2026-12-16";

  const customer = async (type: "enterprise" | "owner_operator") => {
    const tenantId = randomUUID();
    await run(`insert into system_tenant_onboardings
      (id,tenant_id,invited_email,organization_type,bootstrap_role,status,company,subscription,device_provisioning,sim_assignment,features,created_by_user_id)
      values(?,?,?,?,'ENTERPRISE_ADMIN','pending_activation','{}','{}','{}','{}','{}','staff')`,
      [randomUUID(), tenantId, `${tenantId}@t.test`, type]);
    return tenantId;
  };
  const period = (tenantId: string, periodEnd: string, paid: boolean, status = "active") =>
    run(`insert into tenant_licence_periods (tenant_id, application_id, plan_code, device_count, period_start, period_end, status, origin, paid_at)
      values (?, ?, 'standard', 1, ?::date - 365, ?::date, ?, 'purchase', ?)`,
      [tenantId, randomUUID(), periodEnd, periodEnd, status, paid ? new Date("2026-01-01T00:00:00Z") : null]);
  const fitting = async (tenantId: string, orderStatus: string) => {
    const deviceId = randomUUID();
    const imei = `35${Math.floor(Math.random() * 1e13)}`.slice(0, 15);
    await run(`insert into fleet_devices(id,imei,manufacturer,model,firmware_version,tenant_id,status,lifecycle_status) values(?,?,'TrackerKing','TK','1.0',?,'active','registered')`,
      [deviceId, imei, tenantId]);
    const orderId = randomUUID();
    await run(`insert into installation_orders (id, order_number, application_id, tenant_id, scheduled_date, time_slot, address_line, city, state,
        site_contact_name, site_contact_phone, status)
      values (?, ?, ?, ?, now(), 'morning', 'a', 'b', 'c', 'd', '+2348000000000', ?)`,
      [orderId, `ORD-${orderId.slice(0, 8)}`, randomUUID(), tenantId, orderStatus]);
    await run(`insert into installation_device_assignments (id, order_id, device_index, vehicle_id, fleet_device_id) values (?, ?, 0, ?, ?)`,
      [randomUUID(), orderId, randomUUID(), deviceId]);
    return imei;
  };

  beforeAll(async () => {
    orm = await getOrm();
    const [table] = await orm.em.getConnection().execute<{ present: boolean }[]>("select to_regclass('fleet_devices') is not null as present");
    if (table?.present) return;
    const fleet = await MikroORM.init({ ...getConfig(), entities: [DeviceRecordSchema] });
    await fleet.schema.updateSchema({ safe: true });
    await fleet.close();
  });

  it("lists customers without a paid licence in date and only the devices still being fitted for them", async () => {
    const never = await customer("owner_operator");
    const unpaidOnly = await customer("owner_operator");
    await period(unpaidOnly, "2027-12-15", false);
    const paid = await customer("enterprise");
    await period(paid, "2027-06-01", true);
    const inGrace = await customer("enterprise");
    await period(inGrace, "2026-12-10", true, "ended");
    const lapsed = await customer("owner_operator");
    await period(lapsed, "2026-12-01", true, "ended");
    const open = await fitting(unpaidOnly, "in_progress");
    const done = await fitting(unpaidOnly, "completed");
    const licensedFit = await fitting(paid, "in_progress");

    const { unlicensedTenants, installingImeis } = await reader.read(today);

    expect(unlicensedTenants).toEqual(expect.arrayContaining([never, unpaidOnly, lapsed]));
    expect(unlicensedTenants).not.toContain(paid);
    expect(unlicensedTenants).not.toContain(inGrace);
    expect(installingImeis).toContain(open);
    expect(installingImeis).not.toContain(done);
    expect(installingImeis).not.toContain(licensedFit);
  });
});
