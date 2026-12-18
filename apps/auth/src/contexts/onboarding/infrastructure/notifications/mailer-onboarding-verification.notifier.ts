import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { errorMessage } from '@shared/errors';
import { MailerService, SUPPORT_EMAIL, renderTemplate } from '@shared/mailer';
import {
  ONBOARDING_VERIFICATION_CODE_SUBJECT,
  ONBOARDING_VERIFICATION_CODE_TEMPLATE,
  expiryInWords,
} from '@auth/templates/onboarding-verification-code.template';
import { VERIFICATION_CODE_TTL_MS } from '@auth/onboarding/domain/onboarding-application.support';
import {
  VerificationDispatchError,
  type OnboardingVerificationNotifier,
  type VerificationCodeMessage,
} from '@auth/onboarding/domain/ports/onboarding-verification-notifier.port';
import { NotificationSendClient } from './notification-send.client';

/** Sends both codes through notification synchronously, for the system tenant: the applicant has no tenant yet. */
@Injectable()
export class MailerOnboardingVerificationNotifier
  implements OnboardingVerificationNotifier
{
  private readonly logger = new Logger(
    MailerOnboardingVerificationNotifier.name,
  );

  constructor(
    @Inject(NotificationSendClient) private readonly notifications: NotificationSendClient,
    @Optional() @Inject(MailerService) private readonly mailer?: MailerService,
  ) {}

  async sendEmailCode(input: VerificationCodeMessage): Promise<void> {
    try {
      await this.notifications.send({
        channel: 'email',
        to: input.destination,
        subject: renderTemplate(ONBOARDING_VERIFICATION_CODE_SUBJECT, { code: input.code }),
        body: renderTemplate(ONBOARDING_VERIFICATION_CODE_TEMPLATE, {
          code: input.code,
          organizationName: input.organizationName,
          expiry: expiryInWords(VERIFICATION_CODE_TTL_MS / 60_000),
          year: String(new Date().getFullYear()),
          supportEmail: (await this.mailer?.supportEmail()) ?? SUPPORT_EMAIL,
        }),
        contentType: 'html',
        notificationType: 'onboarding_verification_code',
        otp: input.code,
        dedupeKey: input.applicationId,
        usage: { subjectType: 'application', subjectId: input.applicationId },
      });
    } catch (error) {
      this.logger.error(`Onboarding email code dispatch failed: ${errorMessage(error)}`);
      throw new VerificationDispatchError('email');
    }
  }

  async sendSmsCode(input: VerificationCodeMessage): Promise<void> {
    const expiryMinutes = VERIFICATION_CODE_TTL_MS / 60_000;
    try {
      await this.notifications.send({
        channel: 'sms',
        to: input.destination,
        body: `${input.code} is your FleetPro verification code. It expires in ${expiryMinutes} minutes.`,
        contentType: 'text',
        notificationType: 'onboarding_verification_code',
        otp: input.code,
        dedupeKey: input.applicationId,
        usage: { subjectType: 'application', subjectId: input.applicationId },
      });
    } catch (error) {
      this.logger.error(`Onboarding SMS code dispatch failed: ${errorMessage(error)}`);
      throw new VerificationDispatchError('SMS');
    }
  }
}
