import type { StoredInstaller } from '../installer.repository';

/** Who may be offered jobs: installers of a ready device partner, each with verified KYC. */
export interface InstallerPool {
  eligible(active: StoredInstaller[]): Promise<StoredInstaller[]>;
  /** The partner whose stock the order installs; null when it installs none. */
  partnerOfOrder(orderId: string): Promise<string | null>;
}

export const INSTALLER_POOL = Symbol('INSTALLER_POOL');

/** An order on a partner's stock goes to that partner's installers; any other order to any partner's. */
export const forPartner = (pool: StoredInstaller[], partnerId: string | null) =>
  partnerId ? pool.filter((i) => i.partnerId === partnerId) : pool;
