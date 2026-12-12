import {
  emailButton,
  emailDetails,
  emailFallbackLink,
  emailLayout,
  emailMeta,
  emailParagraph,
  emailSection,
  supportLink,
} from '@shared/mailer';

const LINK_WARNING =
  'This link replaces any earlier one, so older links no longer work. It is as good as a password: anyone holding it can see and change your application.';

const REFERENCE = emailMeta('Application reference: {{reference}}');

export const APPLICATION_REJECTED_SUBJECT =
  'Your FleetPro application was not approved';

export const APPLICATION_REJECTED_TEMPLATE = emailLayout({
  title: 'Your Application Rejected!',
  subtitle: 'Your application is not approved at this time.',
  preheader: 'We reviewed the application for {{organizationName}} and cannot approve it at this time.',
  greeting: 'Hello {{organizationName}}!',
  body: [
    emailParagraph('Thank you for your interest in FleetPro Enterprise.'),
    emailParagraph("After reviewing your application, we're unable to approve your application at this time."),
    emailParagraph('<strong>Reason for Rejection:</strong> {{reason}}'),
    emailParagraph('No account has been created and the application is now closed. You can apply again with the same email address once the points above are resolved.'),
    emailButton('Start a new application', '{{applyLink}}'),
    emailFallbackLink('{{applyLink}}'),
    REFERENCE,
  ].join('\n'),
  support: emailParagraph(
    `If you believe this decision was made in error or you have additional information to provide, please contact our support team at ${supportLink()} for assistance.`,
  ),
  thanks: 'Thank you for your understanding.',
});

export const APPLICATION_CHANGES_REQUESTED_SUBJECT =
  'Action needed on your FleetPro application';

export const APPLICATION_CHANGES_REQUESTED_TEMPLATE = emailLayout({
  title: 'More Information Required',
  subtitle: 'We require more information to continue your application.',
  preheader: 'Our reviewers asked for a correction to the application for {{organizationName}}.',
  greeting: 'Hello {{organizationName}}!',
  body: [
    emailParagraph('Thank you for submitting your application to FleetPro Enterprise.'),
    emailParagraph('We are currently reviewing your application and require some additional information before we can proceed.'),
    emailSection('What We Need:', '{{reason}}'),
    emailParagraph('Open your application to replace the documents concerned and submit it again. Nothing else needs redoing.'),
    emailButton('Provide Information', '{{resumeLink}}'),
    emailFallbackLink('{{resumeLink}}'),
    emailParagraph(
      'Please provide the requested information so we can continue processing your application.<br />Once we receive the additional information, our team will continue reviewing your application and notify you of the next steps.',
    ),
    REFERENCE,
  ].join('\n'),
});

export const APPLICATION_RESUME_SUBJECT =
  'Continue your FleetPro application';

export const APPLICATION_RESUME_TEMPLATE = emailLayout({
  title: 'Pick up where you left off',
  preheader: 'Here is the link back into the application for {{organizationName}}.',
  greeting: 'Hello {{organizationName}}!',
  body: [
    emailParagraph('Here is the link back into the FleetPro application for {{organizationName}}. It opens the application exactly as you left it.'),
    emailButton('Continue my application', '{{resumeLink}}'),
    emailFallbackLink('{{resumeLink}}'),
    emailParagraph(LINK_WARNING),
    REFERENCE,
  ].join('\n'),
});

export const NEW_APPLICATION_ALERT_SUBJECT =
  'New FleetPro application';

export const NEW_APPLICATION_ALERT_TEMPLATE = emailLayout({
  title: '{{organizationName}} has applied',
  preheader: '{{organizationName}} has applied and is waiting in the onboarding queue.',
  body: [
    emailParagraph('A new {{applicantType}} application is in the onboarding queue.'),
    emailDetails([
      ['Automated checks', '{{automatedOutcome}}'],
      ['Fleet', '{{vehicleCount}} vehicle(s), {{deviceCount}} device(s) requested'],
    ]),
    REFERENCE,
  ].join('\n'),
  support: false,
  thanks: false,
  signOff: false,
});

export const APPLICATION_PAYMENT_OPEN_SUBJECT =
  'Your FleetPro application is ready for payment';

export const APPLICATION_PAYMENT_OPEN_TEMPLATE = emailLayout({
  title: 'Your Application Approved!',
  subtitle: 'Your application has been successfully approved.',
  preheader: 'Review the devices available for your FleetPro order before paying.',
  greeting: 'Hello {{organizationName}}!',
  body: [
    emailParagraph('Great news! Your FleetPro application has been approved.'),
    emailParagraph('You can now continue to the next step which involves making payment and scheduling an installation.'),
    emailParagraph('{{stockDisclosure}}'),
    emailButton('Continue to payment', '{{resumeLink}}'),
    emailFallbackLink('{{resumeLink}}'),
    emailParagraph(LINK_WARNING),
    REFERENCE,
  ].join('\n'),
  thanks: 'Welcome to FleetPro Enterprise!',
});

export const APPLICATION_PAYMENT_REFUNDED_SUBJECT =
  'Your payment has been refunded — FleetPro';

export const APPLICATION_PAYMENT_REFUNDED_TEMPLATE = emailLayout({
  title: 'Your payment is being refunded',
  preheader: 'The payment for {{organizationName}} did not match the amount due, so we refunded it.',
  greeting: 'Hello {{organizationName}}!',
  body: [
    emailParagraph(
      'The payment we received for the FleetPro application for {{organizationName}} did not match the amount due, so we have refunded it. Your bank can take a few working days to show the money.',
    ),
    emailButton('Open my application', '{{resumeLink}}'),
    emailFallbackLink('{{resumeLink}}'),
    emailParagraph('To go ahead, open your application and pay the amount shown there. This link replaces any earlier one.'),
    REFERENCE,
  ].join('\n'),
});

export const APPLICATION_UNPAID_REMOVAL_SUBJECT =
  'Complete your FleetPro payment to keep your account';

export const APPLICATION_UNPAID_REMOVAL_TEMPLATE = emailLayout({
  title: 'Your account is waiting on payment',
  preheader: 'Your FleetPro account for {{organizationName}} will be removed on {{removalDate}} unless payment is made.',
  greeting: 'Hello {{organizationName}}!',
  body: [
    emailParagraph('Your FleetPro application for {{organizationName}} was approved, but the onboarding payment has not been made.'),
    emailParagraph(
      '<strong>If payment is not made by {{removalDate}}, the account and the details you submitted will be removed and the devices set aside for you will go back into stock.</strong>',
    ),
    emailButton('Complete payment', '{{resumeLink}}'),
    emailFallbackLink('{{resumeLink}}'),
    REFERENCE,
    emailMeta('If you have already paid, reply to this email and our team will check.'),
  ].join('\n'),
});
