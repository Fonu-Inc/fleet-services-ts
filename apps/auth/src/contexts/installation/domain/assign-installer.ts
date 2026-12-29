import { normalizeNigerianState } from '@shared/nigeria';
import { DEFAULT_MAX_ACTIVE_JOBS, type InstallerCapability } from './installer';
import type { StoredInstallationOrder } from './installation-order.repository';
import { takesBooking } from './installer-preferences';
import type { InstallerCandidate, StoredInstaller } from './installer.repository';

export type Booking = Pick<StoredInstallationOrder, 'state' | 'scheduledDate' | 'timeSlot' | 'requiredCapabilities'> & {
  city?: string;
};

const CURRENT_FOR_LEGACY: Partial<Record<InstallerCapability, InstallerCapability>> = {
  device_installation: 'tracker_installation_wiring',
  sim_activation: 'sim_installation_activation',
  device_configuration: 'device_configuration_provisioning',
  fuel_sensor_calibration: 'fuel_sensor_installation_calibration',
  diagnostics_troubleshooting: 'diagnostics_repairs_troubleshooting',
};

function canonical(capability: InstallerCapability): InstallerCapability {
  return CURRENT_FOR_LEGACY[capability] ?? capability;
}

/**
 * Historic records use short capability keys. A short key and its catalogue
 * entry are the same skill whichever side holds which, so both the order and
 * the installer are compared in canonical form. Arbitrary strings can never
 * make an installer eligible.
 */
function hasCapabilities(installer: StoredInstaller, booking: Booking): boolean {
  const required: InstallerCapability[] = booking.requiredCapabilities?.length
    ? booking.requiredCapabilities
    : ['device_installation'];
  const held = new Set(installer.capabilities.map(canonical));
  return required.every((capability) => held.has(canonical(capability)));
}

function stateKey(value: string): string {
  return (normalizeNigerianState(value) ?? value.trim()).toLowerCase();
}

const cityKey = (value: string | null | undefined) => (value ?? '').trim().toLowerCase();

function canTake(
  installer: InstallerCandidate,
  booking: Booking,
  state: string,
  activeJobs: number,
  maxActiveJobs: number,
): boolean {
  return (
    installer.status === 'active' &&
    installer.userId !== null &&
    installer.serviceAreas.some((area) => stateKey(area) === state) &&
    hasCapabilities(installer, booking) &&
    activeJobs < maxActiveJobs &&
    takesBooking(installer, booking)
  );
}

/**
 * Picks the installer for an order: an active, signed-up installer serving the
 * order's state with room for another job, whose partner-set
 * days and hours cover the booked day and slot (Lagos). One based in
 * the order's city is preferred (a soft preference, never a filter), then the
 * least busy, then by name so the same candidates always give the same answer.
 *
 * Installers in `excluded` (those who rejected the order) are never offered it again.
 * Null is a legitimate answer: the order stays unassigned until the sweep
 * finds somebody.
 */
export function chooseInstaller(
  candidates: InstallerCandidate[],
  booking: Booking,
  activeJobs: ReadonlyMap<string, number>,
  excluded: ReadonlySet<string> = new Set(),
  /** Kept last so existing domain callers remain source-compatible. */
  maxActiveJobs: number = DEFAULT_MAX_ACTIVE_JOBS,
): StoredInstaller | null {
  const wanted = stateKey(booking.state);
  const load = (installer: StoredInstaller) => activeJobs.get(installer.id) ?? 0;
  const here = cityKey(booking.city);
  const nearby = (installer: StoredInstaller) => (here !== '' && cityKey(installer.city) === here ? 0 : 1);
  const eligible = candidates.filter(
    (installer) => !excluded.has(installer.id) && canTake(installer, booking, wanted, load(installer), maxActiveJobs),
  );
  eligible.sort((a, b) => nearby(a) - nearby(b) || load(a) - load(b) || a.fullName.localeCompare(b.fullName));
  return eligible[0] ?? null;
}

/**
 * Why an unassigned order is stuck, judged by the same rules as chooseInstaller.
 * `candidates` is the pool already routed to the order's partner (KYC-verified
 * installers of a ready partner). Null means someone could take it now.
 */
export type WaitlistAttentionReason = 'no_ready_installer' | 'no_installer_in_area' | 'no_free_installer';

export function waitlistAttention(
  candidates: InstallerCandidate[],
  booking: Booking,
  activeJobs: ReadonlyMap<string, number>,
  excluded: ReadonlySet<string> = new Set(),
  maxActiveJobs: number = DEFAULT_MAX_ACTIVE_JOBS,
): WaitlistAttentionReason | null {
  const ready = candidates.filter((installer) => installer.status === 'active' && installer.userId !== null);
  if (ready.length === 0) return 'no_ready_installer';
  const wanted = stateKey(booking.state);
  const inArea = ready.filter(
    (installer) => installer.serviceAreas.some((area) => stateKey(area) === wanted) && hasCapabilities(installer, booking),
  );
  if (inArea.length === 0) return 'no_installer_in_area';
  const free = inArea.some(
    (installer) =>
      !excluded.has(installer.id) &&
      canTake(installer, booking, wanted, activeJobs.get(installer.id) ?? 0, maxActiveJobs),
  );
  return free ? null : 'no_free_installer';
}

export type SkipReason = 'busy' | 'full' | 'declined';

/** In-area installers the assigner passed over, and why: turned it down, at their limit, or not free that slot. */
export function skippedInstallers(
  candidates: InstallerCandidate[],
  booking: Booking,
  activeJobs: ReadonlyMap<string, number>,
  declined: ReadonlySet<string>,
  maxActiveJobs: number = DEFAULT_MAX_ACTIVE_JOBS,
): { installerId: string; name: string; why: SkipReason }[] {
  const wanted = stateKey(booking.state);
  return candidates
    .filter((i) => i.status === 'active' && i.userId !== null && i.serviceAreas.some((area) => stateKey(area) === wanted) && hasCapabilities(i, booking))
    .map((i) => ({
      installerId: i.id,
      name: i.fullName,
      why: declined.has(i.id) ? 'declined' as const : (activeJobs.get(i.id) ?? 0) >= maxActiveJobs ? 'full' as const : 'busy' as const,
    }));
}
