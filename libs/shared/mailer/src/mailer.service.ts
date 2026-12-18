import { Inject, Injectable, Logger } from "@nestjs/common";
import { SUPPORT_EMAIL, SUPPORT_EMAIL_PLACEHOLDER } from "./email-layout";
import { MAIL_TRANSPORT, MailAttachment, MailTransport } from "./mailer.port";

export type SendMailOptions = {
  to: string;
  subject: string;
  template: string;
  variables?: Record<string, string>;
  /** The notification_type the notification transport logs it under. */
  kind?: string;
  attachments?: MailAttachment[];
  /** The notification service sends one email per key; a repeat within its window is dropped. */
  dedupeKey?: string;
};

/** Where the admin-set support email comes from; null when none is set. */
export type SupportContactSource = { supportEmail(): Promise<string | null> };

@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private support: SupportContactSource | null = null;

  constructor(@Inject(MAIL_TRANSPORT) private readonly transport: MailTransport) {}

  useSupportContacts(source: SupportContactSource): void {
    this.support = source;
  }

  async supportEmail(): Promise<string> {
    try {
      return (await this.support?.supportEmail())?.trim() || SUPPORT_EMAIL;
    } catch (error) {
      this.logger.warn(`support_email_unavailable:${error instanceof Error ? error.message : "unknown"}`);
      return SUPPORT_EMAIL;
    }
  }

  async send(options: SendMailOptions): Promise<void> {
    const supportEmail = await this.supportEmail();
    const body = renderTemplate(options.template, { supportEmail, ...options.variables }).replaceAll(SUPPORT_EMAIL_PLACEHOLDER, supportEmail);
    await this.transport.send({ to: options.to, subject: options.subject, body, kind: options.kind, attachments: options.attachments, dedupeKey: options.dedupeKey });
  }
}

export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? (key === "supportEmail" ? SUPPORT_EMAIL : `{{${key}}}`));
}
