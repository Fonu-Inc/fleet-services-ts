import { SYSTEM_TENANT_ID } from '@shared/identity';
import { Role } from '@shared/rbac';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { MailerService } from '@shared/mailer';
import {
  NEW_APPLICATION_ALERT_SUBJECT,
  NEW_APPLICATION_ALERT_TEMPLATE,
} from '@auth/templates/onboarding-application-decision.template';
import {
  USER_REPOSITORY,
  type StoredUser,
  type UserRepository,
} from '@auth/session/domain/ports/user-repository.port';
import type {
  NewApplicationAlert,
  OnboardingAdminNotifier,
} from '@auth/onboarding/domain/ports/onboarding-admin-notifier.port';
import { PlatformAlertPublisher } from '../../../../platform-alert.publisher';

/** Only platform admins hear about new applications; back-office, installer and partner accounts in the system tenant do not. */
export const NEW_APPLICATION_ALERT_ROLES: ReadonlySet<string> = new Set([
  Role.SUPER_ADMIN,
  Role.SYSTEM_ADMIN,
  Role.PLATFORM_ADMIN,
]);

/** One address per inbox: case variants of the same address collapse to the first. */
export function newApplicationAlertRecipients(users: StoredUser[]): string[] {
  const seen = new Set<string>();
  const recipients: string[] = [];
  for (const user of users) {
    if (user.tenantId !== SYSTEM_TENANT_ID || user.accountStatus === 'disabled') continue;
    if (!NEW_APPLICATION_ALERT_ROLES.has(user.role)) continue;
    const email = user.email.trim();
    if (!email || seen.has(email.toLowerCase())) continue;
    seen.add(email.toLowerCase());
    recipients.push(email);
  }
  return recipients;
}

@Injectable()
export class MailerOnboardingAdminNotifier implements OnboardingAdminNotifier {
  private readonly logger = new Logger(MailerOnboardingAdminNotifier.name);

  constructor(
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(PlatformAlertPublisher) private readonly alerts: PlatformAlertPublisher,
  ) {}

  async sendNewApplicationAlert(alert: NewApplicationAlert): Promise<void> {
    // The Tenant Applications switch in Notifications settings routes this one.
    await this.alerts.raise({
      alertType: 'new_tenant_signup',
      severity: 'low',
      subject: `New tenant application: ${alert.organizationName}`,
      body: `${alert.organizationName} (${alert.applicantType.replace(/_/g, ' ')}) submitted application ${alert.reference} with ${alert.vehicleCount} vehicle(s). Automated checks: ${alert.automatedOutcome.replace(/_/g, ' ')}.`,
      context: { reference: alert.reference, automatedOutcome: alert.automatedOutcome },
    });

    const recipients = newApplicationAlertRecipients(
      await this.users.findAllByTenant(SYSTEM_TENANT_ID),
    );

    if (recipients.length === 0) {
      this.logger.warn(
        `new_application_alert_no_recipients:${alert.reference}`,
      );
      return;
    }

    for (const to of recipients) {
      try {
        await this.mailer.send({
          to,
          subject: NEW_APPLICATION_ALERT_SUBJECT,
          kind: 'onboarding_new_application_alert',
          dedupeKey: `onboarding_new_application_alert:${alert.reference}:${to.toLowerCase()}`,
          template: NEW_APPLICATION_ALERT_TEMPLATE,
          variables: {
            organizationName: alert.organizationName,
            reference: alert.reference,
            applicantType: alert.applicantType.replace(/_/g, ' '),
            vehicleCount: String(alert.vehicleCount),
            deviceCount: String(alert.deviceCount),
            automatedOutcome: alert.automatedOutcome.replace(/_/g, ' '),
            year: String(new Date().getFullYear()),
          },
        });
      } catch (error) {
        // The application is already submitted and queued. A failed alert must
        // not undo that; the queue still holds the work.
        this.logger.error(
          `new_application_alert_failed:${alert.reference}:${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
    }
  }
}
