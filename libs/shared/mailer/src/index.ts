export { MailerModule } from "./mailer.module";
export { MailerService, SendMailOptions, renderTemplate } from "./mailer.service";
export { MailTransport, MailMessage, MAIL_TRANSPORT } from "./mailer.port";
export { NotificationMailAdapter } from "./notification-mail.adapter";
export { preheader } from "./preheader";
export {
  SUPPORT_EMAIL,
  EmailLayoutOptions,
  emailLayout,
  emailParagraph,
  emailSection,
  emailList,
  emailDetails,
  emailButton,
  emailFallbackLink,
  emailMeta,
  emailCode,
  emailNotice,
  emailTable,
  emailTableRow,
  supportLink,
  supportParagraph,
} from "./email-layout";
