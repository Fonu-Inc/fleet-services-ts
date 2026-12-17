import { Inject, Injectable, Optional } from '@nestjs/common';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import { FeatureFlagsService } from './feature-flags.service';

export const BLOCK_DISPOSABLE_EMAILS_FLAG = 'block_disposable_emails';
export const BLOCK_PLUS_EMAILS_FLAG = 'block_plus_emails';

const DISPOSABLE_DOMAINS = new Set([
  '10minutemail.com', '10minutemail.net', '20minutemail.com', '33mail.com', 'anonaddy.me', 'burnermail.io',
  'byom.de', 'dispostable.com', 'discard.email', 'dropmail.me', 'emailondeck.com', 'fakeinbox.com',
  'fakemail.net', 'getairmail.com', 'getnada.com', 'guerrillamail.biz', 'guerrillamail.com', 'guerrillamail.de',
  'guerrillamail.info', 'guerrillamail.net', 'guerrillamail.org', 'guerrillamailblock.com', 'harakirimail.com',
  'inboxbear.com', 'incognitomail.org', 'jetable.org', 'mailcatch.com', 'maildrop.cc', 'mailinator.com',
  'mailinator.net', 'mailnesia.com', 'mailpoof.com', 'mailsac.com', 'mailtemp.net', 'mintemail.com',
  'mohmal.com', 'moakt.com', 'mytemp.email', 'nada.email', 'sharklasers.com', 'spam4.me', 'spambox.us',
  'spamgourmet.com', 'tempail.com', 'tempinbox.com', 'tempmail.com', 'tempmail.net', 'tempmail.plus',
  'tempmailo.com', 'tempr.email', 'temp-mail.io', 'temp-mail.org', 'throwawaymail.com', 'trashmail.com',
  'trashmail.de', 'trashmail.net', 'yopmail.com', 'yopmail.fr', 'yopmail.net', 'grr.la', 'pokemail.net',
  'emailfake.com', 'emltmp.com', 'linshiyouxiang.net', 'mail.tm', 'mailto.plus', 'fexpost.com', 'wireconnected.com',
]);

export function isDisposableEmail(email: string): boolean {
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  const parts = domain.split('.');
  return parts.some((_, index) => DISPOSABLE_DOMAINS.has(parts.slice(index).join('.')));
}

export function isPlusEmail(email: string): boolean {
  return email.slice(0, email.lastIndexOf('@')).includes('+');
}

/** Addresses refused on sign-up while their flags are on: throwaway inboxes and plus aliases. */
@Injectable()
export class EmailPolicy {
  constructor(@Optional() @Inject(FeatureFlagsService) private readonly flags?: FeatureFlagsService) {}

  async assertAllowed(email: string, field = 'businessEmail'): Promise<void> {
    if (!this.flags) return;
    if (isDisposableEmail(email) && (await this.flags.isOn(BLOCK_DISPOSABLE_EMAILS_FLAG))) {
      throw new OnboardingValidationError(field, 'Temporary or disposable email addresses are not accepted. Please use a permanent address.');
    }
    if (isPlusEmail(email) && (await this.flags.isOn(BLOCK_PLUS_EMAILS_FLAG))) {
      throw new OnboardingValidationError(field, 'Email addresses with a "+" alias are not accepted. Please use the address without it.');
    }
  }
}
