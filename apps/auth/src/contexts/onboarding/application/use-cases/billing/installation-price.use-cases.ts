import { Inject, Injectable } from '@nestjs/common';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import {
  realChanges,
  requirePositiveInt,
  requireReason,
  resolveEffectiveDate,
  toPriceChanges,
  type PriceDelta,
} from '@auth/onboarding/domain/billing-pricing';
import {
  BILLING_PRICE_CHANGE_REPOSITORY,
  type BillingPriceChangeRepository,
} from '@auth/onboarding/domain/billing-price-change.repository';
import {
  BILLING_SETTING_KEYS,
  BILLING_SETTINGS_REPOSITORY,
  type BillingSettingsRepository,
  type PricedSettingsEdit,
} from '@auth/onboarding/domain/billing-settings.repository';
import type { InstallationFees } from '@auth/onboarding/domain/onboarding-order';
import {
  BILLING_AUDIT,
  type BillingActor,
  type BillingAudit,
} from '@auth/onboarding/domain/ports/billing-audit.port';
import { success, toPriceChangeView } from './billing-views';
import { installationFeesFrom, telecomMasterSimNgnFrom } from '../support/installation-fees';

type SetFees = { enterpriseNgn: number | undefined; ownerOperatorNgn: number | undefined };

const ITEM_REF = 'installation_fee';
const SIM_ITEM_REF = 'telecom_master_sim';
const DEVICE_ITEM_REF = 'tracking_device';
const RECENT_HISTORY_LIMIT = 10;

export type UpdateInstallationPriceInput = {
  /** Omitted keeps the current price. */
  enterpriseNgn?: unknown;
  ownerOperatorNgn?: unknown;
  /** Omitted keeps the current SIM price. */
  telecomMasterSimNgn?: unknown;
  /** Omitted keeps the current device price. */
  trackingDeviceNgn?: unknown;
  reason?: unknown;
  effectiveDate?: string;
};

async function view(
  settings: BillingSettingsRepository,
  history: BillingPriceChangeRepository,
) {
  const [stored, recent, simRecent] = await Promise.all([
    settings.getAll(),
    history.list({
      itemType: 'installation_fee',
      itemRef: ITEM_REF,
      page: 1,
      limit: RECENT_HISTORY_LIMIT,
    }),
    history.list({
      itemType: 'telecom_master_sim',
      itemRef: SIM_ITEM_REF,
      page: 1,
      limit: RECENT_HISTORY_LIMIT,
    }),
  ]);
  const fees = installationFeesFrom(stored);
  const touched = [
    stored[BILLING_SETTING_KEYS.installationFeeEnterprise],
    stored[BILLING_SETTING_KEYS.installationFeeOwnerOperator],
  ].filter((setting) => setting !== undefined);
  const lastChangedAt = touched.reduce<Date | null>(
    (latest, setting) =>
      latest === null || setting.updatedAt > latest ? setting.updatedAt : latest,
    null,
  );

  return {
    enterpriseNgn: fees.enterpriseNgn,
    ownerOperatorNgn: fees.ownerOperatorNgn,
    lastChangedAt: lastChangedAt?.toISOString() ?? null,
    priceHistory: recent.items.map(toPriceChangeView),
    telecomMasterSimNgn: telecomMasterSimNgnFrom(stored),
    telecomMasterSimLastChangedAt:
      stored[BILLING_SETTING_KEYS.telecomMasterSim]?.updatedAt.toISOString() ?? null,
    telecomMasterSimPriceHistory: simRecent.items.map(toPriceChangeView),
    trackingDeviceNgn: stored[BILLING_SETTING_KEYS.trackingDevice]?.value ?? null,
    trackingDeviceLastChangedAt:
      stored[BILLING_SETTING_KEYS.trackingDevice]?.updatedAt.toISOString() ?? null,
  };
}

@Injectable()
export class GetInstallationPriceUseCase {
  constructor(
    @Inject(BILLING_SETTINGS_REPOSITORY)
    private readonly settings: BillingSettingsRepository,
    @Inject(BILLING_PRICE_CHANGE_REPOSITORY)
    private readonly history: BillingPriceChangeRepository,
  ) {}

  async execute() {
    return success(await view(this.settings, this.history));
  }
}

@Injectable()
export class UpdateInstallationPriceUseCase {
  constructor(
    @Inject(BILLING_SETTINGS_REPOSITORY)
    private readonly settings: BillingSettingsRepository,
    @Inject(BILLING_PRICE_CHANGE_REPOSITORY)
    private readonly history: BillingPriceChangeRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(BILLING_AUDIT) private readonly audit: BillingAudit,
  ) {}

  async execute(actor: BillingActor, input: UpdateInstallationPriceInput) {
    const next: SetFees = {
      enterpriseNgn: input.enterpriseNgn === undefined ? undefined : requirePositiveInt('enterpriseNgn', input.enterpriseNgn),
      ownerOperatorNgn: input.ownerOperatorNgn === undefined ? undefined : requirePositiveInt('ownerOperatorNgn', input.ownerOperatorNgn),
    };
    const nextSim =
      input.telecomMasterSimNgn === undefined
        ? undefined
        : requirePositiveInt('telecomMasterSimNgn', input.telecomMasterSimNgn);
    const nextDevice =
      input.trackingDeviceNgn === undefined
        ? undefined
        : requirePositiveInt('trackingDeviceNgn', input.trackingDeviceNgn);
    const now = new Date();
    const effectiveDate = resolveEffectiveDate(input.effectiveDate, now);
    const applied: {
      fees: InstallationFees; changed: PriceDelta[]; simChanged: PriceDelta[]; deviceChanged: PriceDelta[]; sim: number; device: number | null; reason?: string;
    } = {
      fees: { enterpriseNgn: null, ownerOperatorNgn: null },
      changed: [],
      simChanged: [],
      deviceChanged: [],
      sim: 0,
      device: null,
    };

    await this.settings.editPriced(actor.userId, (stored) => {
      const currentSim = telecomMasterSimNgnFrom(stored);
      applied.sim = nextSim ?? currentSim ?? 0;
      const currentFees = installationFeesFrom(stored);
      applied.fees = {
        enterpriseNgn: next.enterpriseNgn ?? currentFees.enterpriseNgn,
        ownerOperatorNgn: next.ownerOperatorNgn ?? currentFees.ownerOperatorNgn,
      };
      applied.changed = realChanges(this.deltas(currentFees, next));
      applied.simChanged = realChanges([
        { field: 'unit_price', oldPriceNgn: currentSim ?? 0, newPriceNgn: applied.sim },
      ]);
      const currentDevice = stored[BILLING_SETTING_KEYS.trackingDevice]?.value ?? null;
      applied.device = nextDevice ?? currentDevice;
      applied.deviceChanged = applied.device === null ? [] : realChanges([
        { field: 'unit_price', oldPriceNgn: currentDevice ?? 0, newPriceNgn: applied.device },
      ]);
      if (applied.changed.length === 0 && applied.simChanged.length === 0 && applied.deviceChanged.length === 0) return null;
      applied.reason = requireReason(input.reason);
      const ctx = { actor, reason: applied.reason, effectiveDate, now };
      const fees = this.edit(applied.changed, ctx);
      const sim = this.unitEdit(applied.simChanged, ctx, SIM_ITEM_REF, BILLING_SETTING_KEYS.telecomMasterSim);
      const device = this.unitEdit(applied.deviceChanged, ctx, DEVICE_ITEM_REF, BILLING_SETTING_KEYS.trackingDevice);
      return {
        updates: [...fees.updates, ...sim.updates, ...device.updates],
        changes: [...fees.changes, ...sim.changes, ...device.changes],
      };
    });

    if (applied.reason !== undefined) {
      await this.recordAudit(
        actor,
        applied.fees,
        applied.sim,
        applied.device,
        [...applied.changed, ...applied.simChanged, ...applied.deviceChanged],
        applied.reason,
        effectiveDate,
      );
    }
    return success(await view(this.settings, this.history));
  }

  private deltas(current: InstallationFees, next: SetFees): PriceDelta[] {
    const deltas: PriceDelta[] = [];
    if (next.enterpriseNgn !== undefined) {
      deltas.push({ field: 'enterprise', oldPriceNgn: current.enterpriseNgn ?? 0, newPriceNgn: next.enterpriseNgn });
    }
    if (next.ownerOperatorNgn !== undefined) {
      deltas.push({ field: 'owner_operator', oldPriceNgn: current.ownerOperatorNgn ?? 0, newPriceNgn: next.ownerOperatorNgn });
    }
    return deltas;
  }

  private edit(
    changed: PriceDelta[],
    ctx: { actor: BillingActor; reason: string; effectiveDate: string; now: Date },
  ): PricedSettingsEdit {
    const changes = toPriceChanges({
      deltas: changed,
      itemType: 'installation_fee',
      itemRef: ITEM_REF,
      effectiveDate: ctx.effectiveDate,
      reason: ctx.reason,
      actor: ctx.actor,
      now: ctx.now,
      nextId: () => this.ids.generate(),
    });
    const updates = changed.map((delta) => ({
      key:
        delta.field === 'enterprise'
          ? BILLING_SETTING_KEYS.installationFeeEnterprise
          : BILLING_SETTING_KEYS.installationFeeOwnerOperator,
      value: delta.newPriceNgn,
    }));
    return { updates, changes };
  }

  private unitEdit(
    changed: PriceDelta[],
    ctx: { actor: BillingActor; reason: string; effectiveDate: string; now: Date },
    item: typeof SIM_ITEM_REF | typeof DEVICE_ITEM_REF,
    key: string,
  ): PricedSettingsEdit {
    const changes = toPriceChanges({
      deltas: changed,
      itemType: item,
      itemRef: item,
      effectiveDate: ctx.effectiveDate,
      reason: ctx.reason,
      actor: ctx.actor,
      now: ctx.now,
      nextId: () => this.ids.generate(),
    });
    const updates = changed.map((delta) => ({ key, value: delta.newPriceNgn }));
    return { updates, changes };
  }

  private async recordAudit(
    actor: BillingActor,
    next: InstallationFees,
    telecomMasterSimNgn: number,
    trackingDeviceNgn: number | null,
    changed: PriceDelta[],
    reason: string,
    effectiveDate: string,
  ) {
    await this.audit.record(actor, {
      action: 'system.billing.installation_price_changed',
      entityType: 'billing_setting',
      entityId: ITEM_REF,
      summary: 'Installation price changed',
      metadata: {
        enterpriseNgn: next.enterpriseNgn,
        ownerOperatorNgn: next.ownerOperatorNgn,
        telecomMasterSimNgn,
        trackingDeviceNgn,
        changes: changed,
        reason,
        effectiveDate,
      },
    });
  }
}
