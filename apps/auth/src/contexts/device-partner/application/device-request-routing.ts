import { Inject, Injectable } from '@nestjs/common';
import { candidatePartners } from '../domain/device-request-notice';
import { DevicePartnerRepository } from '../infrastructure/device-partner.repository';

/** Which partners can still take each customer device request; none means the platform decides. */
@Injectable()
export class DeviceRequestRouting {
  constructor(@Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository) {}

  async candidates(ids: string[]): Promise<Map<string, string[]>> {
    if (!this.repo.enabled) return new Map(ids.map((id) => [id, []]));
    // Without the database there are no partners, so the platform decides.
    if (!this.repo.enabled) return new Map(ids.map((id) => [id, []]));
    const requests = (await this.repo.requestModels(ids)).filter((r) => r.status === 'under_review');
    if (!requests.length) return new Map();
    const stocked = await this.repo.stockedModels();
    return new Map(requests.map((r) => [r.id, candidatePartners(r, stocked)]));
  }

  /** Under-review requests no partner can take. */
  async needsPlatform(ids: string[]): Promise<Set<string>> {
    const found = await this.candidates(ids);
    return new Set([...found].filter(([, partners]) => !partners.length).map(([id]) => id));
  }
}
