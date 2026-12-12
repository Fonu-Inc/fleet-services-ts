import { Inject, Injectable } from "@nestjs/common";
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

@Injectable()
export class MailerService {
  constructor(@Inject(MAIL_TRANSPORT) private readonly transport: MailTransport) {}

  async send(options: SendMailOptions): Promise<void> {
    const body = renderTemplate(options.template, options.variables ?? {});
    await this.transport.send({ to: options.to, subject: options.subject, body, kind: options.kind, attachments: options.attachments, dedupeKey: options.dedupeKey });
  }
}

export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? `{{${key}}}`);
}
