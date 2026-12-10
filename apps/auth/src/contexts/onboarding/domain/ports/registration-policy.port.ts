/** Whether the platform is taking new tenant applications, set by Platform Admin. */
export interface RegistrationPolicy {
  registrationOpen(): Promise<boolean>;
}

export const REGISTRATION_POLICY = Symbol('REGISTRATION_POLICY');

export class RegistrationClosedError extends Error {
  readonly code = 'registration_closed';

  constructor() {
    super('New tenant registration is closed at the moment. Please try again later.');
    this.name = 'RegistrationClosedError';
  }
}

export async function assertRegistrationOpen(policy: RegistrationPolicy | undefined): Promise<void> {
  if (policy && !(await policy.registrationOpen())) throw new RegistrationClosedError();
}
