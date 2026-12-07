import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type { KycAuditLog, KycAuditRepository } from '../../domain/kyc-audit';

/**
 * The trail, in Postgres.
 *
 * Insert only, by intent and by trigger: a row that could be edited is not an
 * audit trail. There is no finder here yet because nothing reads the table
 * until PR 2's review screen needs it.
 */
@Injectable()
export class MikroKycAuditRepository implements KycAuditRepository {
  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async append(log: KycAuditLog): Promise<void> {
    const orm = await getAuthOrm(this.config.db);
    await orm.em.fork().getConnection().execute(
      `insert into kyc_audit
        (id, verification_id, subject_type, subject_id, check_name, provider, outcome,
         verdict, provider_reference, latency_ms, reason, event)
       values (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        randomUUID(),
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
  }
}
