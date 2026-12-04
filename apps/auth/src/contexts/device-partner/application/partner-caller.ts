import type { PermissionKey } from '@shared/access';
import { Role } from '@shared/rbac';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import type { AccessResolver } from '../../../access-resolver';
import { DevicePartnerNotFoundError, type StoredDevicePartner } from '../domain/device-partner';
import { isKycCleared } from '../domain/kyc';
import type { DevicePartnerRepository } from '../infrastructure/device-partner.repository';

export type PartnerCaller = { partner: StoredDevicePartner; userId: string; email: string };

/**
 * The active device partner behind the token, holding `permission`. Until its
 * KYC is verified only the setup routes (`setup: true`) answer; everything
 * else, like any refusal here, answers as a missing route.
 */
export async function requirePartner(
  deps: { tokens: TokenService; access: AccessResolver; users: UserRepository; repo: DevicePartnerRepository },
  accessToken: string,
  permission: PermissionKey,
  setup = false,
): Promise<PartnerCaller> {
  const user = deps.tokens.resolveAccessToken(accessToken);
  if (!user || user.role !== Role.DEVICE_PARTNER) throw new DevicePartnerNotFoundError();
  const access = await deps.access.resolve(deps.users, user.id);
  if (!access?.active || access.portal !== 'installer' || !access.permissions.includes(permission)) throw new DevicePartnerNotFoundError();
  const partner = await deps.repo.partner('user_id', user.id);
  if (partner?.status !== 'active') throw new DevicePartnerNotFoundError();
  if (!setup && !isKycCleared((await deps.repo.kyc('partner', partner.id)).status)) throw new DevicePartnerNotFoundError();
  return { partner, userId: user.id, email: user.email };
}
