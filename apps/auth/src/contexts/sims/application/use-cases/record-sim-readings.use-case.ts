import { Inject, Injectable } from '@nestjs/common';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { SYSTEM_MUTATOR_ROLES, ensureSystemActor } from '../../../../system-authz';
import { SIM_REPOSITORY, type SimRepository, type StoredSim } from '../../domain/sim.repository';

export type SimReading = {
  iccid: string;
  dataUsageMb?: number;
  signalStrength?: number;
  networkType?: string;
  roaming?: boolean;
  lastActivity?: string;
  observedAt: string;
};

/** Applies one reading; a reading older than the SIM's last usage report leaves it unchanged. */
export function applySimReading(sim: StoredSim, reading: SimReading): StoredSim | null {
  const observedAt = new Date(reading.observedAt);
  if (sim.usageReportedAt && observedAt <= sim.usageReportedAt) return null;
  const lastActivity = reading.lastActivity ? new Date(reading.lastActivity) : null;
  return {
    ...sim,
    dataUsageMb: reading.dataUsageMb ?? sim.dataUsageMb,
    signalStrength: reading.signalStrength ?? sim.signalStrength,
    networkType: reading.networkType?.trim() || sim.networkType,
    roaming: reading.roaming ?? sim.roaming,
    lastActivity: lastActivity && (!sim.lastActivity || lastActivity > sim.lastActivity) ? lastActivity : sim.lastActivity,
    usageReportedAt: observedAt,
    updatedAt: new Date(),
  };
}

/** The write path for carrier usage, signal and network readings, keyed by ICCID. */
@Injectable()
export class RecordSimReadingsUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(SIM_REPOSITORY) private readonly simRepo: SimRepository,
  ) {}

  async execute(accessToken: string, readings: SimReading[]) {
    await ensureSystemActor(accessToken, this.tokenService, this.userRepository, {
      allowedRoles: SYSTEM_MUTATOR_ROLES,
      forbiddenMessage: 'You are not permitted to record SIM readings',
    });
    const sims = new Map((await this.simRepo.findByIccids([...new Set(readings.map((r) => r.iccid.trim()))])).map((s) => [s.iccid, s]));
    const unknownIccids: string[] = [];
    let updated = 0;
    let stale = 0;
    for (const reading of [...readings].sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt))) {
      const sim = sims.get(reading.iccid.trim());
      if (!sim) {
        unknownIccids.push(reading.iccid);
        continue;
      }
      const next = applySimReading(sim, reading);
      if (!next) {
        stale++;
        continue;
      }
      sims.set(next.iccid, next);
      await this.simRepo.save(next);
      updated++;
    }
    return { status: true, message: 'SIM readings recorded', data: { updated, stale, unknownIccids } };
  }
}
