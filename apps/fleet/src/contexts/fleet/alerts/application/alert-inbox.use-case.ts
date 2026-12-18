import { Inject, Injectable } from "@nestjs/common";
import type { Alert, AlertStatus } from "../domain/alert.entity";
import { ALERT_REPOSITORY, type AlertRepository } from "../domain/alert.repository";
import { ALERT_INBOX_REPOSITORY, type AlertInboxRepository } from "../domain/alert-inbox.repository";

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const CANDIDATES = 500;
const MAX_IDS = 200;
const STATUSES: AlertStatus[] = ["open", "escalated", "acknowledged"];

/** Null scope means every vehicle in the tenant; otherwise only alerts on these vehicles. */
export type AlertScope = ReadonlySet<string> | null;

export type InboxEntry = { alert: Alert; read: boolean };

/** The bell: unresolved alerts from the last 30 days the caller has not cleared, with their own read marks. */
@Injectable()
export class AlertInboxUseCase {
  constructor(
    @Inject(ALERT_REPOSITORY) private readonly alerts: AlertRepository,
    @Inject(ALERT_INBOX_REPOSITORY) private readonly inbox: AlertInboxRepository,
  ) {}

  async list(tenantId: string, userId: string, scope: AlertScope, limit: number, now = new Date()) {
    const entries = await this.entries(tenantId, userId, scope, now);
    return {
      total: entries.length,
      unread: entries.filter((entry) => !entry.read).length,
      items: entries.slice(0, limit),
    };
  }

  /** Without ids, every alert in the caller's bell. */
  async markRead(tenantId: string, userId: string, scope: AlertScope, alertIds?: string[], now = new Date()) {
    const ids = await this.targets(tenantId, userId, scope, alertIds, now);
    await this.inbox.markRead(tenantId, userId, ids, now);
    return { marked: ids.length };
  }

  /** Without ids, every alert in the caller's bell. */
  async clear(tenantId: string, userId: string, scope: AlertScope, alertIds?: string[], now = new Date()) {
    const ids = await this.targets(tenantId, userId, scope, alertIds, now);
    await this.inbox.markCleared(tenantId, userId, ids, now);
    return { cleared: ids.length };
  }

  async isRead(tenantId: string, userId: string, alertId: string): Promise<boolean> {
    return (await this.inbox.findStates(tenantId, userId, [alertId])).has(alertId);
  }

  private async entries(tenantId: string, userId: string, scope: AlertScope, now: Date): Promise<InboxEntry[]> {
    if (scope?.size === 0) return [];
    const alerts = await this.alerts.findAll(tenantId, {
      statusIn: STATUSES,
      vehicleIdIn: scope ? [...scope] : undefined,
      from: new Date(now.getTime() - WINDOW_MS),
      limit: CANDIDATES,
    });
    const states = await this.inbox.findStates(tenantId, userId, alerts.map((alert) => alert.id));
    return alerts
      .filter((alert) => !states.get(alert.id)?.clearedAt)
      .map((alert) => ({ alert, read: states.has(alert.id) }));
  }

  /** Ids outside the caller's scope or tenant are dropped, so a guessed id marks nothing. */
  private async targets(tenantId: string, userId: string, scope: AlertScope, alertIds: string[] | undefined, now: Date) {
    if (!alertIds) return (await this.entries(tenantId, userId, scope, now)).map((entry) => entry.alert.id);
    const found = await Promise.all([...new Set(alertIds)].slice(0, MAX_IDS).map((id) => this.alerts.findById(tenantId, id)));
    return found
      .filter((alert): alert is Alert => !!alert && (!scope || (!!alert.vehicleId && scope.has(alert.vehicleId))))
      .map((alert) => alert.id);
  }
}
