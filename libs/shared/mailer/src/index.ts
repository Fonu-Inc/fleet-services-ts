export { MailerModule } from "./mailer.module";
export { MailerService, SendMailOptions, SupportContactSource, renderTemplate } from "./mailer.service";
export { MailTransport, MailMessage, MailAttachment, MAIL_TRANSPORT, MAX_ATTACHMENT_BYTES } from "./mailer.port";
export { NotificationMailAdapter } from "./notification-mail.adapter";
export { preheader } from "./preheader";
export {
  SUPPORT_EMAIL,
  SUPPORT_EMAIL_PLACEHOLDER,
  DEFAULT_EMAIL_ASSET_BASE_URL,
  emailAssetUrl,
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
