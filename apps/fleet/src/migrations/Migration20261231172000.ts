import { Migration } from "@mikro-orm/migrations";

const plate = (column: string) => `regexp_replace(upper(coalesce(${column}, '')), '[[:space:]./-]', '', 'g')`;
const ISO_DAY = `'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`;

/**
 * Stepped compliance reminders (30, 14, 7 and 1 days) and a one-off alert on expiry, and the vehicle papers
 * read at onboarding or in the app copied onto vehicles that already exist. Auth and fleet share the database;
 * the copy is skipped where auth's tables are absent.
 */
export class Migration20261231172000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_compliance_documents" add column if not exists "last_reminder_offset" int null;`);
    this.addSql(`alter table "fleet_compliance_documents" add column if not exists "expired_alerted_at" timestamptz null;`);

    // A document already reminded under the old single window keeps quiet until its next step.
    this.addSql(`update "fleet_compliance_documents" c set "last_reminder_offset" = case
        when l.days_left <= 1 then 1 when l.days_left <= 7 then 7 when l.days_left <= 14 then 14 else 30 end
      from (select id, case when expiry_date ~ ${ISO_DAY} then expiry_date::date - current_date end as days_left
        from "fleet_compliance_documents") l
      where l.id = c.id and c.reminder_sent_at is not null and c.superseded_at is null and l.days_left between 0 and 30;`);

    this.addSql(`do $$
      begin
        if to_regclass('public.onboarding_vehicle_checks') is null or to_regclass('public.onboarding_applications') is null then
          return;
        end if;
        insert into "fleet_compliance_documents"
          ("id", "tenant_id", "vehicle_id", "document_type", "document_name", "expiry_date", "reminder_days", "created_at", "updated_at")
        select gen_random_uuid()::text, v.tenant_id, v.id, p.document_type,
          case p.document_type when 'vehicle_license' then 'Vehicle licence' else 'Roadworthiness certificate' end,
          to_char(p.licence_expiry, 'YYYY-MM-DD'), 30, now(), now()
        from (
          select distinct on (owner_tenant, plate, c.document_type) c.document_type, c.licence_expiry, owner_tenant, plate
          from "onboarding_vehicle_checks" c
          left join "onboarding_applications" a on a.id = c.application_id
          cross join lateral (select coalesce(c.tenant_id, a.tenant_id) as owner_tenant, ${plate("c.registration_number")} as plate) k
          where c.outcome = 'passed' and c.licence_expiry is not null
            and c.document_type in ('vehicle_license', 'roadworthiness_certificate') and owner_tenant is not null
          order by owner_tenant, plate, c.document_type, c.created_at desc, c.id desc
        ) p
        join "fleet_vehicles" v on v.tenant_id = p.owner_tenant
          and (${plate("v.plate_number")} = p.plate or ${plate("v.registration_number")} = p.plate)
        where p.plate <> ''
          and not exists (select 1 from "fleet_compliance_documents" d
            where d.tenant_id = v.tenant_id and d.vehicle_id = v.id and d.document_type = p.document_type and d.superseded_at is null);
      end $$;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "fleet_compliance_documents" drop column if exists "expired_alerted_at";`);
    this.addSql(`alter table "fleet_compliance_documents" drop column if exists "last_reminder_offset";`);
  }
}
