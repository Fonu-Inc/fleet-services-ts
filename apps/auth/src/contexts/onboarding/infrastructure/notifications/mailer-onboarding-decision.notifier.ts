import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { MailerService } from '@shared/mailer';
import {
  APPLICATION_CHANGES_REQUESTED_SUBJECT,
  APPLICATION_CHANGES_REQUESTED_TEMPLATE,
  APPLICATION_PAYMENT_OPEN_SUBJECT,
  APPLICATION_PAYMENT_OPEN_TEMPLATE,
  APPLICATION_PAYMENT_REFUNDED_SUBJECT,
  APPLICATION_PAYMENT_REFUNDED_TEMPLATE,
  APPLICATION_UNPAID_REMOVAL_SUBJECT,
  APPLICATION_UNPAID_REMOVAL_TEMPLATE,
  APPLICATION_REJECTED_SUBJECT,
  APPLICATION_REJECTED_TEMPLATE,
  APPLICATION_RESUME_SUBJECT,
  APPLICATION_RESUME_TEMPLATE,
} from '@auth/templates/onboarding-application-decision.template';
import type {
  ApplicationChangesRequestedEmail,
  ApplicationDecisionEmail,
  ApplicationResumeEmail,
  MailDelivery,
  OnboardingDecisionNotifier,
} from '@auth/onboarding/domain/ports/onboarding-decision-notifier.port';

@Injectable()
export class MailerOnboardingDecisionNotifier
  implements OnboardingDecisionNotifier
{
  private readonly logger = new Logger(MailerOnboardingDecisionNotifier.name);

  constructor(
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async sendRejected(input: ApplicationDecisionEmail): Promise<MailDelivery> {
    return this.send('onboarding_application_rejected', input.email, APPLICATION_REJECTED_SUBJECT, APPLICATION_REJECTED_TEMPLATE, {
      organizationName: input.organizationName,
      reference: input.reference,
      reason: input.reason,
      applyLink: new URL('/apply', this.config.app.tenantAppUrl).toString(),
      year: String(new Date().getFullYear()),
    });
  }

  async sendChangesRequested(
    input: ApplicationChangesRequestedEmail,
  ): Promise<MailDelivery> {
    const resumeLink = this.buildResumeLink(
      input.applicationId,
      input.applicationToken,
    );

    return this.send(
      'onboarding_changes_requested',
      input.email,
      APPLICATION_CHANGES_REQUESTED_SUBJECT,
      APPLICATION_CHANGES_REQUESTED_TEMPLATE,
      {
        organizationName: input.organizationName,
        reference: input.reference,
        reason: input.reason,
        resumeLink,
        year: String(new Date().getFullYear()),
      },
    );
  }

  sendResumeLink(input: ApplicationResumeEmail): Promise<MailDelivery> {
    return this.sendLink('onboarding_resume_link', input, APPLICATION_RESUME_SUBJECT, APPLICATION_RESUME_TEMPLATE);
  }

  sendPaymentOpen(input: ApplicationResumeEmail): Promise<MailDelivery> {
    return this.sendLink('onboarding_payment_open', input, APPLICATION_PAYMENT_OPEN_SUBJECT, APPLICATION_PAYMENT_OPEN_TEMPLATE);
  }

  sendPaymentRefunded(input: ApplicationResumeEmail): Promise<MailDelivery> {
    return this.sendLink('onboarding_payment_refunded', input, APPLICATION_PAYMENT_REFUNDED_SUBJECT, APPLICATION_PAYMENT_REFUNDED_TEMPLATE);
  }

  sendUnpaidRemovalWarning(input: ApplicationResumeEmail & { removalDate: string }): Promise<MailDelivery> {
    return this.sendLink('onboarding_unpaid_removal_warning', input, APPLICATION_UNPAID_REMOVAL_SUBJECT, APPLICATION_UNPAID_REMOVAL_TEMPLATE, { removalDate: input.removalDate });
  }

  private sendLink(kind: string, input: ApplicationResumeEmail, subject: string, template: string, extra: Record<string, string> = {}): Promise<MailDelivery> {
    return this.send(kind, input.email, subject, template, {
      ...extra,
      organizationName: input.organizationName,
      reference: input.reference,
      stockDisclosure: input.stockDisclosure
        ? `Only ${input.stockDisclosure.ready} of your requested devices are available for this payment. ${input.stockDisclosure.owed} are waitlisted. Your subscription already covers them, and their installation is charged when they are ready.`
        : '',
      resumeLink: this.buildResumeLink(input.applicationId, input.applicationToken),
      year: String(new Date().getFullYear()),
    });
  }

  /**
   * The applicant has no account, so the link carries the draft token. It is as
   * sensitive as the setup link and only ever goes to the address that was
   * verified during the application.
   */
  private buildResumeLink(applicationId: string, applicationToken: string): string {
    const link = new URL('/apply', this.config.app.tenantAppUrl);
    link.searchParams.set('token', applicationToken);
    link.searchParams.set('applicationId', applicationId);
    return link.toString();
  }

  private async send(
    kind: string,
    to: string,
    subject: string,
    template: string,
    variables: Record<string, string>,
  ): Promise<MailDelivery> {
    try {
      await this.mailer.send({ to, subject, template, variables, kind });
      return { delivered: true };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.logger.error(`Onboarding decision email to ${to} failed: ${reason}`);
      return { delivered: false, error: reason };
    }
  }
}
