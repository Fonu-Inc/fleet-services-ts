import { Inject, Injectable } from "@nestjs/common";
import { SESClient, SendEmailCommand } from "@aws-sdk/client-ses";
import { AppConfigService } from "@shared/config";
import { formatMailFrom } from "./mail-from";
import type { MailMessage, MailTransport } from "./mailer.port";

@Injectable()
export class SesMailAdapter implements MailTransport {
  private readonly client: SESClient;
  private readonly from: string;

  constructor(@Inject(AppConfigService) config: AppConfigService) {
    this.client = new SESClient({ region: config.mail.region });
    this.from = formatMailFrom(config.mail.from, config.mail.fromName);
  }

  async send(message: MailMessage): Promise<void> {
    await this.client.send(
      new SendEmailCommand({
        Source: this.from,
        Destination: { ToAddresses: [message.to] },
        Message: {
          Subject: { Data: message.subject, Charset: "UTF-8" },
          Body: { Html: { Data: message.body, Charset: "UTF-8" } },
        },
      }),
    );
  }
}
