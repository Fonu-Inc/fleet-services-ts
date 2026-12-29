import type { PaidOrderRecord } from '@auth/device-stock/domain/fleet-setup-request.port';
import type { SetupRequestStep } from '@auth/installation/domain/ports/installation-fleet.port';

/** A change auth tells fleet about after its own commit; each is safe to send more than once. */
export type FleetSyncCall =
  | { kind: 'release-units'; deviceIds: string[] }
  | { kind: 'transfer-units'; tenantId: string; deviceIds: string[]; orderId?: string }
  | { kind: 'return-units'; tenantId: string; deviceIds: string[] }
  | { kind: 'confirm-payment'; requestId: string; tenantId: string; note: string }
  | { kind: 'setup-request-step'; requestId: string; tenantId: string; step: SetupRequestStep; note: string }
  | { kind: 'paid-order'; requestId: string; order: PaidOrderRecord };
