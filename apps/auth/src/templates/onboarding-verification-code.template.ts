import { emailCode, emailLayout, emailNotice, emailParagraph, supportLink } from '@shared/mailer';

// Gmail offers "Copy code" when the subject and the first line carry the code and the body holds it as one plain string.
export const ONBOARDING_VERIFICATION_CODE_SUBJECT =
  'Your FleetPro verification code is {{code}}';

const NUMBER_WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty',
];

/** Spelled out so no other number sits near the code. */
export function expiryInWords(minutes: number): string {
  const word = NUMBER_WORDS[minutes] ?? ({ 30: 'thirty', 45: 'forty-five', 60: 'sixty' } as Record<number, string>)[minutes] ?? String(minutes);
  return `${word} minute${minutes === 1 ? '' : 's'}`;
}

export const ONBOARDING_VERIFICATION_CODE_TEMPLATE = emailLayout({
  title: 'Verify your email!',
  subtitle: 'To confirm your email address to keep your account secure.',
  preheader: 'Your verification code is {{code}}',
  greeting: 'Hello {{organizationName}}!',
  body: [
    emailParagraph(
      'Thank you for choosing FleetPro Enterprise. Use the verification code below to verify your email address and continue setting up your account.',
    ),
    emailCode('{{code}}', 'This code will expire in <strong>{{expiry}}.</strong>'),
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
