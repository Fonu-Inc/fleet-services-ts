import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { errorMessage } from '@shared/errors';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { insertPlatformUsageEvent } from '../../../../platform-usage-events';
import { kycUsageEvent, type KycAuditLog, type KycAuditRepository } from '../../domain/kyc-audit';

/** Insert only, by intent and by trigger. */
@Injectable()
export class MikroKycAuditRepository implements KycAuditRepository {
  private readonly logger = new Logger(MikroKycAuditRepository.name);

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async append(log: KycAuditLog): Promise<void> {
    const orm = await getAuthOrm(this.config.db);
    const connection = orm.em.fork().getConnection();
    const id = randomUUID();
    const createdAt = new Date();
    await connection.execute(
      `insert into kyc_audit
        (id, created_at, verification_id, subject_type, subject_id, check_name, provider, outcome,
         verdict, provider_reference, latency_ms, reason, event)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        createdAt,
        log.verificationId,
        log.subjectType,
        log.subjectId,
        log.check,
        log.provider,
        log.outcome,
        log.verdict,
        log.providerReference,
        log.latencyMs,
        log.reason,
        log.event,
      ],
    );

    const usage = kycUsageEvent(id, createdAt, log);
    if (!usage) return;
    // The audit row stands even if the usage row cannot be written.
    await insertPlatformUsageEvent((sql, params) => connection.execute(sql, params), usage).catch((error: unknown) =>
      this.logger.warn(`kyc_usage_write_failed:${log.provider}:${log.check ?? 'none'}:${errorMessage(error)}`),
    );
  }
}
