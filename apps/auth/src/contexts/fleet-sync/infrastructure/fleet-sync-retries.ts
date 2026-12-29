import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { attempt, errorMessage, orFallback } from '@shared/errors';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { FLEET_SETUP_REQUEST_PORT, type FleetSetupRequestPort } from '@auth/device-stock/domain/fleet-setup-request.port';
import { FLEET_STOCK_PORT, type FleetStockPort } from '@auth/device-stock/domain/fleet-stock.port';
import { INSTALLATION_FLEET, type InstallationFleet } from '@auth/installation/domain/ports/installation-fleet.port';
import { FleetDeviceRefusedError } from '@auth/installation/domain/installation-job.errors';
import type { FleetSyncCall } from '../domain/fleet-sync-call';

const MAX_ATTEMPTS = 12;
const MAX_BACKOFF_MINUTES = 60;

type RetryRow = { id: string; call: FleetSyncCall; attempts: number };

/**
 * Sends after-commit changes to fleet. A failure that may pass is queued in
 * `fleet_sync_retries` and re-sent by the sweep with backoff; a refusal means
 * fleet already moved on, so it is dropped. Rows that keep failing are parked
 * (next_attempt_at null) for someone to look at.
 */
@Injectable()
export class FleetSyncRetries {
  private readonly logger = new Logger(FleetSyncRetries.name);

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(FLEET_STOCK_PORT) private readonly stock: FleetStockPort,
    @Inject(FLEET_SETUP_REQUEST_PORT) private readonly setupRequests: FleetSetupRequestPort,
    @Inject(INSTALLATION_FLEET) private readonly installation: InstallationFleet,
  ) {}

  get enabled() { return this.config.persistence.backend === 'mikro-orm'; }

  /** Never throws: the caller's commit already stands. */
  async run(call: FleetSyncCall): Promise<void> {
    if ('deviceIds' in call && !call.deviceIds.length) return;
    const outcome = await this.trySend(call);
    if (outcome === 'sent' || outcome === 'dropped') return;
    this.logger.warn(`fleet_sync_queued:${call.kind}:${outcome}`);
    if (!this.enabled) return;
    await orFallback(
      async () => {
        const em = (await getAuthOrm(this.config.db)).em.fork();
        await em.execute(
          `insert into fleet_sync_retries (id, call, attempts, last_error, next_attempt_at)
           values (?, ?::jsonb, 1, ?, now() + interval '1 minute')`,
          [randomUUID(), JSON.stringify(call), outcome],
        );
      },
      undefined,
      (error) => this.logger.error(`fleet_sync_queue_failed:${call.kind}:${JSON.stringify(call)}:${errorMessage(error)}`),
    );
  }

  async sweep(limit = 20): Promise<number> {
    if (!this.enabled) return 0;
    const em = (await getAuthOrm(this.config.db)).em.fork();
    return em.transactional(async (tx) => {
      const rows = await tx.execute<RetryRow[]>(
        `select id, call, attempts from fleet_sync_retries
         where next_attempt_at <= now() order by next_attempt_at limit ? for update skip locked`,
        [limit],
      );
      for (const row of rows) {
        const outcome = await this.trySend(row.call);
        if (outcome === 'sent' || outcome === 'dropped') {
          await tx.execute('delete from fleet_sync_retries where id = ?', [row.id]);
          continue;
        }
        const attempts = row.attempts + 1;
        if (attempts >= MAX_ATTEMPTS) {
          this.logger.error(`fleet_sync_parked:${row.id}:${JSON.stringify(row.call)}:${outcome}`);
          await this.noteTransfer(row.call, outcome);
          await tx.execute('update fleet_sync_retries set attempts = ?, last_error = ?, next_attempt_at = null where id = ?', [attempts, outcome, row.id]);
        } else {
          await tx.execute(
            'update fleet_sync_retries set attempts = ?, last_error = ?, next_attempt_at = now() + make_interval(mins => ?) where id = ?',
            [attempts, outcome, Math.min(2 ** attempts, MAX_BACKOFF_MINUTES), row.id],
          );
        }
      }
      return rows.length;
    });
  }

  /** 'sent', 'dropped', or the error to retry on. */
  private async trySend(call: FleetSyncCall): Promise<string> {
    const sent = await attempt(() => this.send(call));
    if (sent.ok) {
      await this.noteTransfer(call, null);
      return 'sent';
    }
    const { error } = sent;
    if (error instanceof ConflictException || error instanceof NotFoundException || error instanceof FleetDeviceRefusedError) {
      this.logger.warn(`fleet_sync_dropped:${call.kind}:${errorMessage(error)}`);
      await this.noteTransfer(call, errorMessage(error));
      return 'dropped';
    }
    return errorMessage(error) || 'failed';
  }

  private async send(call: FleetSyncCall): Promise<void> {
    switch (call.kind) {
      case 'release-units':
        return this.stock.releaseUnits(call.deviceIds);
      case 'transfer-units': {
        const ids = call.orderId ? await this.stillInOrder(call.orderId, call.deviceIds) : call.deviceIds;
        return this.unitsMoved(ids, await this.stock.transferUnits(call.tenantId, ids));
      }
      case 'return-units':
        return this.unitsMoved(call.deviceIds, await this.stock.returnUnits(call.tenantId, call.deviceIds));
      case 'confirm-payment':
        return this.setupRequests.confirmPayment({ id: call.requestId, tenantId: call.tenantId }, call.note);
      case 'setup-request-step':
        return this.installation.advanceSetupRequest(call.tenantId, call.requestId, call.step, call.note);
      case 'paid-order':
        return this.setupRequests.recordPaidOrder({ id: call.requestId, tenantId: call.order.tenantId }, call.order);
    }
  }

  /**
   * Sends a paid order's units to the customer now, for the partner's Send again. Returns the units
   * fleet still would not move; a failure to reach fleet at all throws.
   */
  async transferNow(tenantId: string, orderId: string, deviceIds: string[]): Promise<string[]> {
    const ids = await this.stillInOrder(orderId, deviceIds);
    const moved = ids.length ? await this.stock.transferUnits(tenantId, ids) : [];
    const missing = ids.filter((id) => !moved.includes(id));
    await this.noteTransfer({ kind: 'transfer-units', tenantId, deviceIds: ids, orderId }, missing.length ? `fleet did not move ${missing.join(', ')}` : null);
    return missing;
  }

  /** A paid order shows when its units did not reach the customer, so the partner can send them again. */
  private async noteTransfer(call: FleetSyncCall, problem: string | null) {
    if (call.kind !== 'transfer-units' || !call.orderId || !this.enabled) return;
    const text = problem && `The units did not reach the customer's account (${problem.slice(0, 300)}). Send them again, or contact support if it keeps failing.`;
    await orFallback(async () => {
      const em = (await getAuthOrm(this.config.db)).em.fork();
      await em.execute(text
        ? 'update device_orders set transfer_failed_at = coalesce(transfer_failed_at, now()), transfer_problem = ? where id = ?'
        : `update device_orders o set transfer_failed_at = null, transfer_problem = null where o.id = ? and o.transfer_failed_at is not null
            and not exists (select 1 from device_order_units u join fleet_devices d on d.id = u.device_id
              where u.order_id = o.id and u.removed_at is null and d.tenant_id is distinct from o.tenant_id)`,
      text ? [text, call.orderId] : [call.orderId]);
    }, undefined, (error) => this.logger.warn(`device_order_transfer_note_failed:${call.orderId}:${errorMessage(error)}`));
  }

  /** A unit swapped out since the call was queued may be held for another order by now, so it must not move. */
  private async stillInOrder(orderId: string, deviceIds: string[]) {
    const em = (await getAuthOrm(this.config.db)).em.fork();
    const rows = await em.execute<{ device_id: string }[]>(
      `select device_id from device_order_units where order_id = ? and removed_at is null and device_id in (select jsonb_array_elements_text(?::jsonb))`,
      [orderId, JSON.stringify(deviceIds)]);
    return rows.map((r) => r.device_id);
  }

  /** A unit fleet would not move is a refusal: it was fitted, faulty or moved elsewhere, and a retry would not change that. */
  private unitsMoved(asked: string[], moved: string[]) {
    const missing = asked.filter((id) => !moved.includes(id));
    if (missing.length) throw new ConflictException(`fleet did not move ${missing.join(', ')}`);
  }
}
