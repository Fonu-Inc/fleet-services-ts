import { emailButton, emailFallbackLink, emailLayout, emailParagraph } from '@shared/mailer';

export const VERIFY_EMAIL_SUBJECT = "Confirm your email address — FleetPro";

export const VERIFY_EMAIL_TEMPLATE = emailLayout({
  title: 'Verify your email!',
  subtitle: 'To confirm your email address to keep your account secure.',
  preheader: 'Confirm your email address to activate your account.',
  greeting: 'Welcome aboard, {{firstName}}!',
  body: [
    emailParagraph(
      "You're almost ready to start managing your fleet with FleetPro. Before you dive in, we need to verify that this email address belongs to you.",
    ),
    emailParagraph(
      'Click the button below to confirm your email and activate your account. This link is valid for <strong>24 hours</strong>.',
    ),
    emailButton('Verify Email Address', '{{verificationLink}}'),
    emailFallbackLink('{{verificationLink}}'),
    emailParagraph("If you didn't create a FleetPro account, you can safely ignore this email."),
  ].join('\n'),
  note: 'This email was sent to {{email}}.',
});
