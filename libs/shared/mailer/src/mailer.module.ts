import { Module } from "@nestjs/common";
import { ConfigModule, AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { MAIL_TRANSPORT } from "./mailer.port";
import { MailerService } from "./mailer.service";
import { NotificationMailAdapter } from "./notification-mail.adapter";
import { NullMailAdapter } from "./null-mail.adapter";

/** Every email goes to the notification service, which owns the provider. Tests send nothing. */
@Module({
  imports: [ConfigModule],
  providers: [
    NullMailAdapter,
    {
      provide: MAIL_TRANSPORT,
      inject: [NullMailAdapter, AppConfigService, EVENT_BUS],
      useFactory: (nullAdapter: NullMailAdapter, config: AppConfigService, bus: EventBus) =>
        process.env.NODE_ENV === "test" ? nullAdapter : new NotificationMailAdapter(bus, config.eventSigningSecret),
    },
    MailerService,
  ],
  exports: [MailerService],
})
export class MailerModule {}
