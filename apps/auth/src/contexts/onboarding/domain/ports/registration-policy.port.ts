/** Whether the platform is taking new tenant applications, set by Platform Admin. */
export interface RegistrationPolicy {
  registrationOpen(): Promise<boolean>;
  /** False while this account type (owner_operator or enterprise) is switched off. */
  applicantTypeOpen?(applicantType: string): Promise<boolean>;
}

export const REGISTRATION_POLICY = Symbol('REGISTRATION_POLICY');

export class RegistrationClosedError extends Error {
  readonly code = 'registration_closed';

  constructor() {
    super('New tenant registration is closed at the moment. Please try again later.');
    this.name = 'RegistrationClosedError';
  }
}

export class AccountTypeClosedError extends Error {
  readonly code = 'account_type_disabled';

  constructor() {
    super('This account type is not available right now.');
    this.name = 'AccountTypeClosedError';
  }
}

export async function assertRegistrationOpen(policy: RegistrationPolicy | undefined, applicantType?: string): Promise<void> {
  if (policy && !(await policy.registrationOpen())) throw new RegistrationClosedError();
  if (policy?.applicantTypeOpen && applicantType && !(await policy.applicantTypeOpen(applicantType))) {
    throw new AccountTypeClosedError();
  }
}
