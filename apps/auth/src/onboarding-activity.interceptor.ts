import {
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  type NestInterceptor,
  SetMetadata,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Observable, tap } from 'rxjs';
import { ActivityLogService } from './activity-log.service';
import { errorMessage, orFallback } from '@shared/errors';

type ApplicationActivity = { action: string; summary: string };

const RECORDS_APPLICATION_ACTIVITY = 'records_application_activity';

/** Puts a successful call on the application's timeline. */
export const RecordsApplicationActivity = (action: string, summary: string) =>
  SetMetadata(RECORDS_APPLICATION_ACTIVITY, { action, summary } satisfies ApplicationActivity);

type ResponseBody = { data?: { id?: string; automatedDecision?: string } } | undefined;

/**
 * Writes what the applicant did to the audit trail the admin timeline reads.
 * Declared per route so a new route opts in visibly, and written after the
 * response so a refused call never appears to have happened.
 */
@Injectable()
export class OnboardingActivityInterceptor implements NestInterceptor {
  private readonly logger = new Logger(OnboardingActivityInterceptor.name);

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(ActivityLogService) private readonly activityLog: ActivityLogService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const activity = this.reflector.get<ApplicationActivity | undefined>(
      RECORDS_APPLICATION_ACTIVITY,
      context.getHandler(),
    );
    if (!activity) return next.handle();

    const params = context.switchToHttp().getRequest<{ params?: Record<string, string> }>().params;
    return next.handle().pipe(
      tap((body: ResponseBody) => {
        const applicationId = params?.applicationId ?? body?.data?.id;
        if (applicationId) void this.recordAll(applicationId, activity, body);
      }),
    );
  }

  private async recordAll(applicationId: string, activity: ApplicationActivity, body: ResponseBody) {
    await this.record(applicationId, activity.action, activity.summary, 'Applicant');
    const decision = body?.data?.automatedDecision;
    // The verification finishes after the response now; its listener records
    // the decision when it is actually made.
    if (decision && decision !== 'in_progress') {
      await this.record(applicationId, 'automated_decision', `Automated decision: ${decision.replace('_', ' ')}`, null);
    }
  }

  private async record(applicationId: string, action: string, summary: string, actorName: string | null) {
    // The trail is a record of the call, never a reason for it to fail.
    await orFallback(
      () =>
        this.activityLog.record({
          tenantId: 'system',
          service: 'auth',
          action: `onboarding.application.${action}`,
          entityType: 'onboarding_application',
          entityId: applicationId,
          summary,
          actorId: null,
          actorRole: null,
          actorName,
          metadata: { applicationId },
        }),
      undefined,
      (error) => this.logger.warn(`onboarding_activity_record_failed:${applicationId}:${errorMessage(error)}`),
    );
  }
}
