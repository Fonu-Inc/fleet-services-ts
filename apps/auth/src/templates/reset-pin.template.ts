import { emailButton, emailFallbackLink, emailLayout, emailParagraph } from '@shared/mailer';

export const RESET_PIN_SUBJECT = 'Reset your FleetPro PIN';

export const RESET_PIN_EMAIL_TEMPLATE = emailLayout({
  title: 'Reset your PIN',
  preheader: 'Open the link on your phone to choose a new PIN. It expires in 30 minutes.',
  greeting: 'Hello,',
  body: [
    emailParagraph('We received a request to reset the sign-in PIN for the FleetPro app. Open this link on the phone you use FleetPro on:'),
    emailButton('Reset PIN', '{{resetLink}}'),
    emailFallbackLink('{{resetLink}}'),
    emailParagraph("This link works once and expires in 30 minutes. If you didn't ask to reset your PIN, you can ignore this email."),
  ].join('\n'),
});
