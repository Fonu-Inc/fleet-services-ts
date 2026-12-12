import { emailButton, emailFallbackLink, emailLayout, emailParagraph } from '@shared/mailer';

export const FORGOT_PASSWORD_SUBJECT = "Reset your FleetPro password";

export const FORGOT_PASSWORD_EMAIL_TEMPLATE = emailLayout({
  title: 'Reset your password',
  preheader: 'Use the link inside to choose a new password. It expires in 1 hour.',
  greeting: 'Hello,',
  body: [
    emailParagraph('We received a request to reset your password. Click the button below to proceed:'),
    emailButton('Reset Password', '{{resetLink}}'),
    emailFallbackLink('{{resetLink}}'),
    emailParagraph("This link will expire in 1 hour. If you didn't request a password reset, you can safely ignore this email."),
  ].join('\n'),
});

export const FORGOT_PASSWORD_SMS_TEMPLATE =
  "Your TruckMoov password reset code is: {{code}}. It expires in 10 minutes.";
