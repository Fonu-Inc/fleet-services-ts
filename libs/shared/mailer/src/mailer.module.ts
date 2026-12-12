import { Module } from "@nestjs/common";
import { ConfigModule, AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { MAIL_TRANSPORT } from "./mailer.port";
import { MailerService } from "./mailer.service";
import { NotificationMailAdapter } from "./notification-mail.adapter";
import { NullMailAdapter } from "./null-mail.adapter";
import { SesMailAdapter } from "./ses-mail.adapter";
import { SmtpMailAdapter } from "./smtp-mail.adapter";

@Module({
  imports: [ConfigModule],
  providers: [
    NullMailAdapter,
    {
      provide: MAIL_TRANSPORT,
      inject: [NullMailAdapter, AppConfigService, { token: EVENT_BUS, optional: true }],
      useFactory: (nullAdapter: NullMailAdapter, config: AppConfigService, bus?: EventBus) => {
        if (config.mail.transport === "notification") {
          if (!bus) throw new Error("MAIL_TRANSPORT=notification needs the event bus");
          return new NotificationMailAdapter(bus, config.eventSigningSecret);
        }
        if (config.mail.transport === "ses") return new SesMailAdapter(config);
        if (config.mail.transport === "smtp") return new SmtpMailAdapter(config);
        return nullAdapter;
      },
    },
    MailerService,
  ],
  exports: [MailerService],
})
export class MailerModule {}
