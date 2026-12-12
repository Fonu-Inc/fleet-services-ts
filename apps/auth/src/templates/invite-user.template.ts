import { emailButton, emailFallbackLink, emailLayout, emailParagraph } from '@shared/mailer';

export const INVITE_USER_SUBJECT = "You've been invited to FleetPro — set up your account";

export const INVITE_USER_TEMPLATE = emailLayout({
  title: "You've been invited to join FleetPro",
  subtitle: 'Role: {{role}}',
  preheader: 'Set your password to start using your account.',
  body: [
    emailParagraph(
      'Someone on your team has set up a FleetPro account for you. Click the button below to create your password and get started — it only takes a minute.',
    ),
    emailParagraph('This invitation link expires in <strong>72 hours</strong>.'),
    emailParagraph('<strong>Complete your account setup:</strong>'),
    emailButton('Set Up Your Password', '{{inviteLink}}'),
    emailFallbackLink('{{inviteLink}}'),
    emailParagraph("If you weren't expecting this invitation, you can safely ignore this email."),
  ].join('\n'),
});
