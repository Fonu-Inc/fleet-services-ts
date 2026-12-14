import { createHmac, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '@shared/config';

/** Capability links that let a customer open and pay a stock offer without signing in. */
@Injectable()
export class DeviceStockOfferLinks {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}
  token(id: string) {
    const key = this.config.auth.jwtSecret;
    if (key.length < 16 || key === 'replace-me') throw new ServiceUnavailableException('Offer links are not configured');
    return createHmac('sha256', key).update(`truckmoov/device-stock-offer/v1/${id}`).digest('hex');
  }
  authenticate(id: string, token: unknown) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
      !timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(this.token(id), 'hex'))) throw new NotFoundException('Stock request not found');
  }
  link(id: string) {
    const url = new URL(`/stock-offer/${encodeURIComponent(id)}`, this.config.app.tenantAppUrl);
    // Use a fragment so the capability isn't sent with document requests, logs, or referrers.
    url.hash = `token=${this.token(id)}`;
    return url.toString();
  }
  tenantOfferPath(id: string, rootId: string) {
    return `/stock-offer/${encodeURIComponent(id)}?request=${encodeURIComponent(rootId)}`;
  }
}
