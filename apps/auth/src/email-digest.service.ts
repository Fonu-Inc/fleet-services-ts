import { errorMessage } from '@shared/errors';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { runIfLockFree } from '@shared/db';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { emailLayout, emailParagraph, emailTable, emailTableRow, MailerService } from '@shared/mailer';
import { sweepSafely } from '@shared/observability';
import { AccessResolver } from './access-resolver';
import { USER_REPOSITORY } from './contexts/auth/session';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { getAuthOrm } from './contexts/auth/session/infrastructure/persistence/auth-orm';
import { humanize } from './readable-csv';

export const EMAIL_DIGEST_LOCK_ID = 8_246_113_070_083;
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
/** Africa/Lagos has no daylight saving: its day starts at 23:00 UTC. */
const LAGOS_OFFSET_MS = 60 * 60 * 1000;
const SEND_AFTER_LAGOS_HOUR = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

export type DigestLine = { category: string; count: number };

/** The previous Lagos day as [start, end) in UTC, and its date. */
export function previousLagosDay(now: Date): { day: string; from: Date; to: Date } {
  const lagosNow = now.getTime() + LAGOS_OFFSET_MS;
  const todayStartLagos = Math.floor(lagosNow / DAY_MS) * DAY_MS;
  const from = new Date(todayStartLagos - DAY_MS - LAGOS_OFFSET_MS);
  return { day: new Date(todayStartLagos - DAY_MS).toISOString().slice(0, 10), from, to: new Date(from.getTime() + DAY_MS) };
}

/** Daily email of the previous day's activity, to users who switched Email Digest on and may read the activity log. */
@Injectable()
export class EmailDigestService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(EmailDigestService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AccessResolver) private readonly access: AccessResolver,
    @Inject(MailerService) private readonly mailer: MailerService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    this.timer = setInterval(() => sweepSafely(this.logger, 'email_digest', () => this.run()), CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async run(now: Date = new Date()): Promise<number> {
    const lagosHour = new Date(now.getTime() + LAGOS_OFFSET_MS).getUTCHours();
    if (lagosHour < SEND_AFTER_LAGOS_HOUR) return 0;
    const orm = await getAuthOrm(this.config.db);
    const result = await runIfLockFree(orm, EMAIL_DIGEST_LOCK_ID, () => this.sendFor(previousLagosDay(now)));
    return result.acquired ? result.value : 0;
  }

  private async sendFor(window: { day: string; from: Date; to: Date }): Promise<number> {
    const connection = (await getAuthOrm(this.config.db)).em.fork().getConnection();
    const done = await connection.execute<Array<{ day: string }>>(`select day from auth_email_digest_runs where day = ?`, [window.day]);
    if (done.length > 0) return 0;

    const subscribers = await connection.execute<Array<{ id: string; email: string; tenant_id: string }>>(
      `select id, email, tenant_id from auth_users
       where (notification_preferences->>'emailDigest')::boolean is true and account_status <> 'disabled' and tenant_id <> ?`,
      [SYSTEM_TENANT_ID],
    );
    const lines = new Map<string, Promise<DigestLine[]>>();
    let sent = 0;
    for (const subscriber of subscribers) {
      try {
        const access = await this.access.resolve(this.users, subscriber.id);
        if (!access?.active || !access.permissions.includes('tenant.activity.read')) continue;
        if (!lines.has(subscriber.tenant_id)) {
          lines.set(subscriber.tenant_id, this.activity(subscriber.tenant_id, window.from, window.to));
        }
        const activity = await lines.get(subscriber.tenant_id)!;
        if (activity.length === 0) continue;
        await this.mailer.send({
          to: subscriber.email,
          kind: 'activity_digest',
          subject: `Your FleetPro activity for ${window.day}`,
          template: DIGEST_TEMPLATE,
          variables: {
            day: window.day,
            total: String(activity.reduce((sum, line) => sum + line.count, 0)),
            rows: activity.map((line) => emailTableRow([escapeHtml(line.category), String(line.count)], true)).join(''),
          },
        });
        sent++;
      } catch (error) {
        this.logger.warn(`email_digest_failed:${subscriber.id}:${errorMessage(error)}`);
      }
    }
    await connection.execute(`insert into auth_email_digest_runs (day, sent_count, ran_at) values (?, ?, now()) on conflict (day) do nothing`, [window.day, sent], 'run');
    this.logger.log(`email_digest:${JSON.stringify({ day: window.day, subscribers: subscribers.length, sent })}`);
    return sent;
  }

  private async activity(tenantId: string, from: Date, to: Date): Promise<DigestLine[]> {
    const connection = (await getAuthOrm(this.config.db)).em.fork().getConnection();
    const rows = await connection.execute<Array<{ entity_type: string; count: string }>>(
      `select entity_type, count(*) as count from activity_logs
       where tenant_id = ? and occurred_at >= ? and occurred_at < ?
       group by entity_type order by count(*) desc`,
      [tenantId, from, to],
    );
    return rows.map((row) => ({ category: humanize(row.entity_type), count: Number(row.count) }));
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export const DIGEST_TEMPLATE = emailLayout({
  title: 'Daily summary for {{day}}',
  preheader: '{{total}} activities were recorded in your organisation.',
  body: [
    emailParagraph('{{total}} activities were recorded in your organisation.'),
    emailTable(['Area', 'Activities'], '{{rows}}', true),
  ].join('\n'),
  note: 'Turn this email off under Settings, Notifications, Email Digest.',
});
