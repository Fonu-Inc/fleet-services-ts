import { emailCode, emailLayout, emailNotice, emailParagraph, supportLink } from '@shared/mailer';

export const ONBOARDING_VERIFICATION_CODE_SUBJECT =
  'Your verification code — FleetPro';

export const ONBOARDING_VERIFICATION_CODE_TEMPLATE = emailLayout({
  title: 'Verify your email!',
  subtitle: 'To confirm your email address to keep your account secure.',
  preheader: 'Your code to continue the application for {{organizationName}}.',
  greeting: 'Hello {{organizationName}}!',
  body: [
    emailParagraph(
      'Thank you for choosing FleetPro Enterprise. Use the verification code below to verify your email address and continue setting up your account.',
    ),
    emailCode('{{code}}', 'This code will expire in <strong>{{expiryMinutes}} minutes.</strong>'),
    emailNotice(
      'For Your Security',
      'Do not share this code with anyone. FleetPro Enterprise will never ask you to provide verification code outside the verification process.',
    ),
  ].join('\n'),
  support: emailParagraph(
    `Enter this code to verify your email. If you have any questions or need assistance, feel free to reach out to us at ${supportLink()}. If you did not start an application, ignore this email.`,
  ),
  thanks: false,
});
