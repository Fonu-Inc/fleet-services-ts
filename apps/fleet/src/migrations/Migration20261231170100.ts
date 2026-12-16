import { Migration } from "@mikro-orm/migrations";
import { OWNER_OPERATOR_ORGANISATION_TYPE, ROLE_IDS, Role } from "@shared/rbac";

/**
 * Behaviour events no longer need a known driver, and vehicles in an owner-operator
 * organisation are owned by its owner operator, as new ones now are.
 */
export class Migration20261231170100 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_driver_behavior_events" alter column "driver_id" drop not null;`);
    this.addSql(`do $$ begin
      if to_regclass('auth_users') is not null and to_regclass('system_tenant_onboardings') is not null then
        update "fleet_vehicles" v set "owner_operator_id" = owner.id
          from (select distinct on (u.tenant_id) u.tenant_id::text as tenant_id, u.id
                  from system_tenant_onboardings o
                  join auth_users u on u.tenant_id::text = o.tenant_id::text and u.role_id = ${ROLE_IDS[Role.OWNER_OPERATOR]}
                 where o.organization_type = '${OWNER_OPERATOR_ORGANISATION_TYPE}'
                 order by u.tenant_id, u.created_at) owner
         where v."tenant_id"::text = owner.tenant_id and v."owner_operator_id" is null;
      end if;
    end $$;`);
  }

  override async down(): Promise<void> {
    this.addSql(`delete from "fleet_driver_behavior_events" where "driver_id" is null;`);
    this.addSql(`alter table "fleet_driver_behavior_events" alter column "driver_id" set not null;`);
  }
}
