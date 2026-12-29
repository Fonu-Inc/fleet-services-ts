import { ConflictException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import axios from 'axios';
import { AppConfigService } from '@shared/config';
import { type ServiceCaller, createServiceCaller } from '@shared/identity';
import type { FleetSetupRequestPort, PaidOrderRecord, SetupRequestDecision, SetupRequestRef } from '../../domain/fleet-setup-request.port';

@Injectable()
export class HttpFleetSetupRequestAdapter implements FleetSetupRequestPort {
  private readonly logger = new Logger(HttpFleetSetupRequestAdapter.name);
  private readonly caller: ServiceCaller;

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.caller = createServiceCaller(config, 'auth');
  }

  decide(ref: SetupRequestRef, d: SetupRequestDecision) {
    return this.post(ref, 'decision', { ...d });
  }

  startInstallation(ref: SetupRequestRef, installerId: string | null, note: string | null) {
    return this.post(ref, 'installation-started', { installerId, note });
  }

  confirmPayment(ref: SetupRequestRef, note: string) {
    return this.post(ref, 'payment-confirmed', { note });
  }

  completeInstallation(ref: SetupRequestRef, note: string | null) {
    return this.post(ref, 'completed', { note });
  }

  recordPaidOrder(ref: SetupRequestRef, order: PaidOrderRecord) {
    return this.post(ref, 'paid-order', { ...order });
  }

  private async post(ref: SetupRequestRef, step: string, body: Record<string, unknown>): Promise<void> {
    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) throw new ServiceUnavailableException('Device service is not configured');
    const response = await axios.post<{ message?: string }>(
      `${this.config.auth.fleetServiceUrl}/fleet/internal/device-setup-requests/${encodeURIComponent(ref.id)}/${step}`,
      { ...body, tenantId: ref.tenantId },
      { headers, timeout: 15000, validateStatus: () => true },
    ).catch((error: unknown) => {
      this.logger.warn(`fleet_setup_request_${step}_failed:${ref.id}:${error instanceof Error ? error.message : 'unknown'}`);
      return null;
    });
    if (response && response.status >= 200 && response.status < 300) return;
    if (response) this.logger.warn(`fleet_setup_request_${step}_refused:${ref.id}:${response.status}`);
    if (response?.status === 409) throw new ConflictException(response.data?.message ?? 'The device request changed. Refresh and try again.');
    if (response?.status === 404) throw new NotFoundException('Device request not found');
    throw new ServiceUnavailableException('The device request could not be updated. Try again.');
  }
}
