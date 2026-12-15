import { ForbiddenError } from '@auth/session/domain/errors/forbidden.error';
import { InvalidAccessTokenError } from '@auth/session/domain/errors/invalid-access-token.error';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type {
  InstallerRepository,
  StoredInstaller,
} from '@auth/installation/domain/installer.repository';
import type {
  InstallationOrderRepository,
  StoredInstallationOrder,
} from '@auth/installation/domain/installation-order.repository';
import { InstallationJobNotFoundError } from '@auth/installation/domain/installation-job.errors';

/**
 * The installer behind the caller's token: sub, then installers.user_id.
 * Checked on every request, so a suspension shuts out tokens already issued.
 * Only read-only callers pass cached; one that saves the installer back reads fresh.
 */
export async function currentInstaller(
  deps: { tokens: TokenService; installers: InstallerRepository },
  accessToken: string,
  cached = false,
): Promise<StoredInstaller> {
  const user = deps.tokens.resolveAccessToken(accessToken);
  if (!user) throw new InvalidAccessTokenError();
  const installer = await (cached ? deps.installers.findByUserIdCached(user.id) : deps.installers.findByUserId(user.id));
  // A deleted installer's token still verifies; 401 lets the portal sign it out instead of hiding every route.
  if (!installer) throw new InvalidAccessTokenError();
  if (installer.status !== 'active') throw new ForbiddenError('This endpoint is reserved for installers');
  return installer;
}

/** The caller's own job. Another installer's job answers exactly like a missing one. */
export async function installerJob(
  deps: { tokens: TokenService; installers: InstallerRepository; orders: InstallationOrderRepository },
  accessToken: string,
  jobId: string,
): Promise<{ installer: StoredInstaller; order: StoredInstallationOrder }> {
  const [installer, order] = await Promise.all([currentInstaller(deps, accessToken, true), deps.orders.findById(jobId)]);
  if (!order || order.installerId !== installer.id) throw new InstallationJobNotFoundError();
  return { installer, order };
}
