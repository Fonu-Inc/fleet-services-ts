import { emailLayout, emailParagraph } from '@shared/mailer';

export const PASSKEY_ADDED_SUBJECT = 'A passkey was added to your FleetPro account';
export const PASSKEY_REMOVED_SUBJECT = 'A passkey was removed from your FleetPro account';

export const PASSKEY_ADDED_EMAIL_TEMPLATE = emailLayout({
  title: 'Passkey added',
  preheader: 'You can now use it to confirm your sign-ins.',
  greeting: 'Hello,',
  body: [
    emailParagraph('A passkey named <strong>{{passkeyName}}</strong> was added to your installer account. After your password, you can use it to confirm that it is you when you sign in to the installer portal.'),
    emailParagraph("If you didn't add it, sign in to the portal, remove it under your security settings and change your password."),
  ].join('\n'),
});

export const PASSKEY_REMOVED_EMAIL_TEMPLATE = emailLayout({
  title: 'Passkey removed',
  preheader: 'It can no longer confirm your sign-ins.',
  greeting: 'Hello,',
  body: [
    emailParagraph('The passkey named <strong>{{passkeyName}}</strong> was removed from your installer account. It can no longer confirm your sign-ins.'),
    emailParagraph("If you didn't remove it, sign in to the portal and change your password."),
  ].join('\n'),
});
