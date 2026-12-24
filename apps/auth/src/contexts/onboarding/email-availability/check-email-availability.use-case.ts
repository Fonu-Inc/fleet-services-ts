import { Inject, Injectable, Optional } from '@nestjs/common';
import { EmailPolicy } from '../../../email-policy';
import { USER_REPOSITORY } from '@auth/session';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { validateBusinessEmail } from '@auth/onboarding/domain/onboarding-application.validation';
import { SharedRead } from '@shared/http';
import { EmailBloomService } from './email-bloom.service';

const TAKEN_MEMO_MS = 30_000;
const ACCOUNT = 'account';

/**
 * Answers while the applicant is still typing. The filter settles the common
 * case, an address nobody has used, without a query; a "maybe" is confirmed
 * with the same two lookups the save runs, which stays the final check. A taken
 * address is remembered briefly, so repeating it cannot reach the database each time.
 */
@Injectable()
export class CheckEmailAvailabilityUseCase {
  private readonly holders = new SharedRead<string | null>(TAKEN_MEMO_MS, 5_000, (holder) => holder !== null);

  constructor(
    @Inject(EmailBloomService) private readonly bloom: EmailBloomService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Optional() @Inject(EmailPolicy) private readonly emailPolicy?: EmailPolicy,
  ) {}

  async execute(rawEmail: unknown, ownApplicationId?: string) {
    const email = validateBusinessEmail(rawEmail);
    await this.emailPolicy?.assertAllowed(email);
    const available = !(await this.bloom.mightContain(email)) || !(await this.isTaken(email, ownApplicationId));
    return { status: true, message: 'success', data: { available } };
  }

  private async isTaken(email: string, ownApplicationId?: string): Promise<boolean> {
    const holder = await this.holders.get(email, () => this.holderOf(email));
    return holder !== null && holder !== ownApplicationId;
  }

  /** The application using the address, ACCOUNT when a user has it, or null. */
  private async holderOf(email: string): Promise<string | null> {
    const [user, live] = await Promise.all([
      this.users.findByEmail(email, 'tenant'),
      this.applications.findLiveByBusinessEmail(email),
    ]);
    return user ? ACCOUNT : (live?.id ?? null);
  }
}
