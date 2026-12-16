import { Migration } from '@mikro-orm/migrations';

const LOCATION_TEXT = `'^(WHERE|URL|POSITION)'`;
const isLocation = (text: string) => `upper(regexp_replace(${text}, '\\s', '', 'g')) ~ ${LOCATION_TEXT}`;

const withoutLocation = (list: string) => `(select coalesce(jsonb_agg(c order by ord), '[]'::jsonb)
  from jsonb_array_elements(${list}) with ordinality as e(c, ord)
  where not (case jsonb_typeof(c)
    when 'string' then ${isLocation("c #>> '{}'")}
    when 'object' then coalesce(c->>'purpose', '') = 'location' or ${isLocation("coalesce(c->>'command', '')")}
    else false end))`;

const POSITION = `(reply ~* '[NS]\\s*-?\\d{1,2}\\.\\d+\\s*,\\s*[EW]\\s*-?\\d{1,3}\\.\\d+'
  or reply ~* '\\y(lat|lati|latitude|lon|lng|long|longitude)\\s*[:=]'
  or reply ~* '(maps\\.google\\.|google\\.[a-z.]+/maps|goo\\.gl/maps|maps\\.app\\.goo\\.gl)')`;

/** Removes every stored command that makes a tracker report its location, and positions in stored replies. */
export class Migration20261231235000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`update device_partner_models set commands = ${withoutLocation('commands')} where jsonb_typeof(commands) = 'array'`);
    this.addSql(`update device_partner_models set pending_revision = jsonb_set(pending_revision, '{commands}', ${withoutLocation("pending_revision->'commands'")})
      where pending_revision is not null and jsonb_typeof(pending_revision->'commands') = 'array'`);
    this.addSql(`update system_device_models set sms_commands = ${withoutLocation('sms_commands')} where jsonb_typeof(sms_commands) = 'array'`);
    this.addSql(`update installation_device_commands set reply = 'Location removed' where reply is not null and ${POSITION}`);
  }

  override async down(): Promise<void> {}
}
