import { Inject, Injectable } from '@nestjs/common';
import type { PermissionKey } from '@shared/access';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { AccessResolver } from '../../../access-resolver';
import { ActivityLogService } from '../../../activity-log.service';
import { DEVICE_SETUP_REQUEST_REPOSITORY, type DeviceSetupRequestRepository } from '../../../device-setup-request.repository';
import { DevicePartnerNotFoundError } from '../domain/device-partner';
import { modelsFor } from '../domain/device-request-notice';
import { DevicePartnerRepository } from '../infrastructure/device-partner.repository';
import { requirePartner, type PartnerCaller } from './partner-caller';
import { DeviceOrderSwaps } from '../../device-orders/application/device-order-swaps';
import { ordersArePayFirst } from '../../device-orders/domain/device-order-errors';

/** Customer device requests a partner sees, and the paid orders the platform filled with its units. */
@Injectable()
export class PartnerDeviceRequestsUseCases {
  constructor(
    @Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AccessResolver) private readonly access: AccessResolver,
    @Inject(ActivityLogService) private readonly activity: ActivityLogService,
    @Inject(DEVICE_SETUP_REQUEST_REPOSITORY) private readonly requests: DeviceSetupRequestRepository,
    @Inject(DeviceOrderSwaps) private readonly swaps: DeviceOrderSwaps,
  ) {}

  /** Paid orders the platform filled with this partner's units. */
  async orders(token: string, query: { state?: string; status?: string; page?: unknown; limit?: unknown } = {}) {
    const { partner } = await this.caller(token, 'installer.stock.read');
    return this.swaps.list(partner.id, query);
  }

  async replacements(token: string, orderId: string, deviceId: string, query: { q?: unknown; page?: unknown; limit?: unknown } = {}) {
    const { partner } = await this.caller(token, 'installer.stock.read');
    return this.swaps.replacements(partner.id, orderId, deviceId, query);
  }

  async swapMany(token: string, orderId: string, input: { swaps?: unknown; reason?: unknown }) {
    const caller = await this.caller(token, 'installer.stock.manage');
    const result = await this.swaps.swapMany(caller.partner.id, caller.userId, orderId, input.swaps, input.reason);
    await this.audit(caller, 'device_order.unit_swapped',
      `Swapped ${result.swaps.map((x) => `${x.oldImei} for ${x.newImei}`).join(', ')} in order ${orderId}`, orderId, { swaps: input.swaps }, 'device_order');
    return result.order;
  }

  async resend(token: string, orderId: string) {
    const caller = await this.caller(token, 'installer.stock.manage');
    const order = await this.swaps.resend(caller.partner.id, orderId);
    await this.audit(caller, 'device_order.units_resent', `Sent the units of order ${orderId} to the customer again`, orderId, {}, 'device_order');
    return order;
  }

  async swap(token: string, orderId: string, deviceId: string, input: { replacementDeviceId?: unknown; reason?: unknown }) {
    const caller = await this.caller(token, 'installer.stock.manage');
    const result = await this.swaps.swap(caller.partner.id, caller.userId, { orderId, deviceId, replacementDeviceId: input.replacementDeviceId, reason: input.reason });
    await this.audit(caller, 'device_order.unit_swapped', `Swapped ${result.swaps[0]!.oldImei} for ${result.swaps[0]!.newImei} in order ${orderId}`, orderId,
      { oldDeviceId: deviceId, newDeviceId: input.replacementDeviceId }, 'device_order');
    return result.order;
  }

  async list(token: string) {
    const { partner } = await this.caller(token, 'installer.stock.read');
    return { requests: await this.visible(partner.id) };
  }

  /** Kept answering until the partner screens move to paid orders; approving no longer holds units. */
  async approve(token: string, _id: string, _input: { imeis?: unknown; note?: unknown; fillRest?: unknown }) {
    await this.caller(token, 'installer.stock.manage');
    throw ordersArePayFirst();
  }

  private async visible(partnerId: string) {
    const [rows, approved, stock, units] = await Promise.all([
      this.repo.partnerDeviceRequests(partnerId),
      this.repo.models({ partnerId, status: 'approved' }),
      this.repo.stockByModel(partnerId),
      this.repo.ownUnits(partnerId),
    ]);
    const inStock = new Set(stock.filter((s) => s.available > 0).map((s) => s.model_id));
    const stocked = approved.filter((m) => inStock.has(m.id));
    return rows.flatMap(({ stockModelId, requester: _r, ...row }) => {
      if (row.status !== 'under_review') return row.heldImeis.length ? [{ ...row, availableImeis: [] as string[] }] : [];
      const ids = new Set(modelsFor({ ...row, stockModelId }, stocked).map((m) => m.id));
      if (!ids.size) return [];
      return [{ ...row, availableImeis: units.filter((u) => ids.has(u.modelId)).map((u) => u.imei) }];
    });
  }

  private async one(partnerId: string, id: string) {
    const row = (await this.visible(partnerId)).find((r) => r.id === id);
    if (!row) throw new DevicePartnerNotFoundError();
    return row;
  }

  private caller(token: string, permission: PermissionKey) {
    return requirePartner({ tokens: this.tokens, access: this.access, users: this.users, repo: this.repo }, token, permission);
  }

  private audit(caller: PartnerCaller, action: string, summary: string, entityId: string, extra: Record<string, unknown> = {}, entityType = 'device_setup_request') {
    return this.activity.record({
      tenantId: SYSTEM_TENANT_ID, service: 'auth', action, entityType, entityId, summary,
      actorId: caller.userId, actorRole: 'DEVICE_PARTNER', actorEmail: caller.email, metadata: { partnerId: caller.partner.id, ...extra },
    });
  }
}
