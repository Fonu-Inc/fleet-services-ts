import { Injectable } from "@nestjs/common";
import type { AlertInboxRepository, AlertInboxState } from "../domain/alert-inbox.repository";

@Injectable()
export class InMemoryAlertInboxRepository implements AlertInboxRepository {
  private readonly store = new Map<string, AlertInboxState>();

  private key(tenantId: string, userId: string, alertId: string) {
    return `${tenantId}:${userId}:${alertId}`;
  }

  async findStates(tenantId: string, userId: string, alertIds: readonly string[]) {
    const states = new Map<string, AlertInboxState>();
    for (const alertId of alertIds) {
      const state = this.store.get(this.key(tenantId, userId, alertId));
      if (state) states.set(alertId, { ...state });
    }
    return states;
  }

  async markRead(tenantId: string, userId: string, alertIds: readonly string[], at: Date) {
    for (const alertId of alertIds) {
      const key = this.key(tenantId, userId, alertId);
      if (!this.store.has(key)) this.store.set(key, { alertId, readAt: at, clearedAt: null });
    }
  }

  async markCleared(tenantId: string, userId: string, alertIds: readonly string[], at: Date) {
    for (const alertId of alertIds) {
      const key = this.key(tenantId, userId, alertId);
      const existing = this.store.get(key);
      this.store.set(key, { alertId, readAt: existing?.readAt ?? at, clearedAt: existing?.clearedAt ?? at });
    }
  }
}
