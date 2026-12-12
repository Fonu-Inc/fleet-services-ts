import { Injectable } from "@nestjs/common";
import { MailMessage, MailTransport } from "./mailer.port";

@Injectable()
export class NullMailAdapter implements MailTransport {
  async send(message: MailMessage): Promise<void> {
    const { attachments, ...rest } = message;
    console.log("[mailer:null]", { ...rest, attachments: attachments?.map((a) => a.filename) });
  }
}
