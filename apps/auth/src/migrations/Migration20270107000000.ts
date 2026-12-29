import { Migration } from '@mikro-orm/migrations';

const JOB_HISTORY_STEPS = [
  'booked', 'asked', 'accepted', 'declined', 'no_one_left', 'picked', 'set_out', 'started', 'problem_reported',
  'resumed', 'overdue', 'rescheduled', 'returned', 'completed', 'cancelled',
] as const;

/**
 * Append-only history of each installation job. Every status or installer change is written by a trigger in
 * the transaction that makes it; callers add who acted and why through transaction-local settings.
 */
export class Migration20270107000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "installation_job_history" (
      "id" bigserial primary key,
      "order_id" varchar(64) not null references "installation_orders" ("id") on delete cascade,
      "step" varchar(32) not null check ("step" in (${JOB_HISTORY_STEPS.map((s) => `'${s}'`).join(', ')})),
      "at" timestamptz not null default clock_timestamp(),
      "installer_id" varchar(64) null,
      "installer_name" varchar(200) null,
      "actor_type" varchar(16) not null check ("actor_type" in ('system', 'installer', 'partner', 'platform')),
      "actor_partner_id" varchar(64) null,
      "actor_id" varchar(64) null,
      "actor_name" varchar(200) null,
      "reason" text null,
      "attention_reason" varchar(32) null,
      "skipped" jsonb not null default '[]'
    );`);
    this.addSql('create index if not exists "installation_job_history_order" on "installation_job_history" ("order_id", "at" desc, "id" desc);');
    this.addSql(`create or replace function installation_job_history_deny() returns trigger language plpgsql as $$
      begin raise exception 'installation job history is append-only'; end $$;`);
    this.addSql(`drop trigger if exists "installation_job_history_append_only" on "installation_job_history";
      create trigger "installation_job_history_append_only" before update or delete on "installation_job_history"
      for each row when (pg_trigger_depth() = 0) execute function installation_job_history_deny();`);
    // Names are kept with the row so the history still reads after an installer leaves. With no one named, the
    // installer's own steps are theirs and anything else is the system's.
    this.addSql(`create or replace function installation_job_history_fill() returns trigger language plpgsql as $$
      begin
        if new.installer_id is not null and new.installer_name is null then
          select trim(first_name || ' ' || last_name) into new.installer_name from installers where id = new.installer_id;
        end if;
        if new.actor_type is null then
          if new.actor_id is null and new.step in ('declined', 'accepted', 'set_out', 'started', 'problem_reported', 'completed') then
            new.actor_type := 'installer'; new.actor_id := new.installer_id; new.actor_name := new.installer_name;
          else
            new.actor_type := 'system';
          end if;
        end if;
        return new;
      end $$;`);
    this.addSql(`drop trigger if exists "installation_job_history_fill" on "installation_job_history";
      create trigger "installation_job_history_fill" before insert on "installation_job_history"
      for each row execute function installation_job_history_fill();`);
    this.addSql(`create or replace function installation_job_history_write() returns trigger language plpgsql as $$
      declare
        context text := nullif(current_setting('installation_job.step', true), '');
        actor_id text := nullif(current_setting('installation_job.actor_id', true), '');
        actor_name text := nullif(current_setting('installation_job.actor_name', true), '');
        actor_type text := nullif(current_setting('installation_job.actor_type', true), '');
        actor_partner text := nullif(current_setting('installation_job.actor_partner_id', true), '');
        why text := nullif(current_setting('installation_job.reason', true), '');
        kind text;
        who text := new.installer_id;
      begin
        if tg_op = 'INSERT' then
          insert into installation_job_history (order_id, step, actor_type, actor_partner_id, actor_id, actor_name)
          values (new.id, 'booked', actor_type, actor_partner, actor_id, actor_name);
          if new.installer_id is not null then
            insert into installation_job_history (order_id, step, installer_id, actor_type, actor_partner_id, actor_id, actor_name)
            values (new.id, case when context = 'picked' then 'picked' else 'asked' end, new.installer_id, actor_type, actor_partner, actor_id, actor_name);
          end if;
          return new;
        end if;
        if new.status is not distinct from old.status and new.installer_id is not distinct from old.installer_id then
          if new.scheduled_date is distinct from old.scheduled_date or new.time_slot is distinct from old.time_slot then
            insert into installation_job_history (order_id, step, installer_id, actor_type, actor_partner_id, actor_id, actor_name)
            values (new.id, 'rescheduled', new.installer_id, actor_type, actor_partner, actor_id, actor_name);
          end if;
          return new;
        end if;
        if context = 'picked' and new.installer_id is not null then kind := 'picked';
        elsif old.status = 'assigned' and new.status = 'unassigned' then
          kind := case when context = 'declined' then 'declined' else 'returned' end; who := old.installer_id;
        elsif old.status = 'issue_reported' and new.status <> 'cancelled' then kind := 'resumed';
        elsif new.status = 'assigned' and new.installer_id is distinct from old.installer_id then kind := 'asked';
        elsif new.status = old.status and new.installer_id is null then kind := 'returned'; who := old.installer_id;
        elsif new.status = old.status then kind := 'picked';
        else
          kind := case new.status
            when 'scheduled' then case when old.status = 'assigned' then 'accepted' else 'rescheduled' end
            when 'en_route' then 'set_out'
            when 'in_progress' then 'started'
            when 'issue_reported' then 'problem_reported'
            when 'overdue' then 'overdue'
            when 'unassigned' then 'returned'
            when 'completed' then 'completed'
            when 'cancelled' then 'cancelled'
            else null end;
          if new.installer_id is null then who := old.installer_id; end if;
        end if;
        if kind is null then return new; end if;
        insert into installation_job_history (order_id, step, installer_id, actor_type, actor_partner_id, actor_id, actor_name, reason)
        values (new.id, kind, who, actor_type, actor_partner, actor_id, actor_name,
          case when kind in ('declined', 'problem_reported', 'cancelled') then why end);
        return new;
      end $$;`);
    this.addSql(`drop trigger if exists "installation_job_history_write" on "installation_orders";
      create trigger "installation_job_history_write" after insert or update of "status", "installer_id", "scheduled_date", "time_slot" on "installation_orders"
      for each row execute function installation_job_history_write();`);
    // Older jobs: only what the job row and the declines really show. No "asked" time was kept, so none is made up.
    this.addSql(`insert into installation_job_history (order_id, step, at, installer_id, reason)
      select o.id, s.step, s.at, s.installer_id, s.reason from installation_orders o
      cross join lateral (values
        ('booked', o.created_at, null::varchar, null::text),
        ('accepted', o.accepted_at, null, null),
        ('started', o.started_at, o.installer_id, null),
        ('problem_reported', o.issue_reported_at, o.installer_id, null),
        ('completed', o.completed_at, o.installer_id, null),
        ('cancelled', o.cancelled_at, null, null)
      ) s(step, at, installer_id, reason)
      where s.at is not null and not exists (select 1 from installation_job_history h where h.order_id = o.id)
      union all
      select r.order_id, 'declined', r.rejected_at, r.installer_id, r.reason from installation_offer_rejections r
      join installation_orders o on o.id = r.order_id
      where not exists (select 1 from installation_job_history h where h.order_id = r.order_id);`);
  }

  override async down(): Promise<void> {
    this.addSql('drop trigger if exists "installation_job_history_write" on "installation_orders";');
    this.addSql('drop function if exists installation_job_history_write();');
    this.addSql('drop table if exists "installation_job_history";');
    this.addSql('drop function if exists installation_job_history_fill();');
    this.addSql('drop function if exists installation_job_history_deny();');
  }
}
