import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { PermissionKey } from '@shared/access';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import { DeviceSetupStockApprovalService } from '@auth/device-stock/application/services/device-setup-stock-approval.service';
import { AccessResolver } from '../../../access-resolver';
import { ActivityLogService } from '../../../activity-log.service';
import { DEVICE_SETUP_REQUEST_REPOSITORY, type DeviceSetupRequestRepository } from '../../../device-setup-request.repository';
import { DevicePartnerNotFoundError, DevicePartnerStateError } from '../domain/device-partner';
import { modelsFor } from '../domain/device-request-notice';
import { chosenUnitsProblem } from '../domain/partner-device-request';
import { DevicePartnerRepository } from '../infrastructure/device-partner.repository';
import { requirePartner, type PartnerCaller } from './partner-caller';
import { DeviceOrderSwaps } from '../../device-orders/application/device-order-swaps';

const TAKEN = 'Another partner already took this request.';

/** Customer device requests a partner can fill; it approves one by picking its own units. */
@Injectable()
export class PartnerDeviceRequestsUseCases {
  constructor(
    @Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AccessResolver) private readonly access: AccessResolver,
    @Inject(ActivityLogService) private readonly activity: ActivityLogService,
    @Inject(DEVICE_SETUP_REQUEST_REPOSITORY) private readonly requests: DeviceSetupRequestRepository,
    @Inject(DeviceSetupStockApprovalService) private readonly approval: DeviceSetupStockApprovalService,
    @Inject(DeviceOrderSwaps) private readonly swaps: DeviceOrderSwaps,
  ) {}

  /** Paid orders the platform filled with this partner's units. */
  async orders(token: string, state?: string) {
    const { partner } = await this.caller(token, 'installer.stock.read');
    return this.swaps.list(partner.id, state ?? 'allocated');
  }

  async replacements(token: string, orderId: string, deviceId: string) {
    const { partner } = await this.caller(token, 'installer.stock.read');
    return this.swaps.replacements(partner.id, orderId, deviceId);
  }

  async swap(token: string, orderId: string, deviceId: string, input: { replacementDeviceId?: unknown; reason?: unknown }) {
    const caller = await this.caller(token, 'installer.stock.manage');
    const result = await this.swaps.swap(caller.partner.id, caller.userId, { orderId, deviceId, replacementDeviceId: input.replacementDeviceId, reason: input.reason });
    await this.audit(caller, 'device_order.unit_swapped', `Swapped ${result.swap.oldImei} for ${result.swap.newImei} in order ${orderId}`, orderId,
      { oldDeviceId: deviceId, newDeviceId: input.replacementDeviceId }, 'device_order');
    return result.order;
  }

  async list(token: string) {
    const { partner } = await this.caller(token, 'installer.stock.read');
    return { requests: await this.visible(partner.id) };
  }

  async approve(token: string, id: string, input: { imeis?: unknown; note?: unknown; fillRest?: unknown }) {
    const caller = await this.caller(token, 'installer.stock.manage');
    const imeis = Array.isArray(input.imeis) ? input.imeis.map((i) => String(i).replace(/\s+/g, '')) : [];
    const fillRest = input.fillRest === true;
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 500) : null;
    const row = await this.waiting(caller.partner.id, id);
    const models = modelsFor(row, await this.repo.models({ partnerId: caller.partner.id, status: 'approved' }));
    const problem = chosenUnitsProblem(row, imeis, await this.repo.ownUnits(caller.partner.id, imeis), new Set(models.map((m) => m.id)), fillRest);
    if (problem?.kind === 'unavailable') throw new DevicePartnerStateError(problem.message);
    if (problem) throw new OnboardingValidationError('imeis', problem.message);
    if (!this.approval.enabled) throw new ServiceUnavailableException('Device stock is not available');
    const request = await this.requests.findById(id);
    if (!request) throw new DevicePartnerNotFoundError();
    const held = await this.approval.approvePartnerUnits(request, caller.userId, note, { partnerId: caller.partner.id, imeis, fillRest });
    const assigned = held - imeis.length;
    const summary = assigned
      ? `${row.referenceNumber} approved with ${held} units: ${imeis.length} picked, ${assigned} assigned by the system`
      : `${row.referenceNumber} approved with ${imeis.length} units`;
    await this.audit(caller, 'installer.device_partner.device_request_approved', summary, id, { picked: imeis.length, assigned });
    return this.one(caller.partner.id, id);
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

  private async waiting(partnerId: string, id: string) {
    const row = (await this.repo.partnerDeviceRequests(partnerId)).find((r) => r.id === id);
    const status = row?.status ?? (await this.requests.findById(id))?.status;
    if (status && status !== 'under_review') throw new DevicePartnerStateError(TAKEN);
    if (!row || !(await this.visible(partnerId)).some((r) => r.id === id)) throw new DevicePartnerNotFoundError();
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
