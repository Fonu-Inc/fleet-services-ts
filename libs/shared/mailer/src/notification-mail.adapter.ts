import { randomUUID } from "node:crypto";
import { signNotification, type EventBus } from "@shared/eventbus";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import type { MailMessage, MailTransport } from "./mailer.port";

/** Hands the rendered email to the notification service; an unacked publish throws like a failed SMTP send. Bodies may carry reset or invite links, so notification stores only the subject. */
export class NotificationMailAdapter implements MailTransport {
  constructor(
    private readonly bus: EventBus,
    private readonly signingSecret: string,
  ) {}

  async send(message: MailMessage): Promise<void> {
    if (!this.signingSecret) throw new Error("EVENT_SIGNING_SECRET is not set");
    const envelope = {
      id: randomUUID(),
      type: "notification.send",
      version: 1,
      occurred_at: new Date().toISOString(),
      tenant_id: SYSTEM_TENANT_ID,
      data: {
        recipient: message.to,
        channel: "email",
        content: `${message.subject}\n\n${message.body}`,
        content_type: "html",
        withhold_body: true,
        notification_type: message.kind ?? "email",
      },
    };
    await this.bus.publish(
      `tm.${SYSTEM_TENANT_ID}.notification.send`,
      signNotification(this.signingSecret, envelope),
      { requireAck: true },
    );
  }
}
