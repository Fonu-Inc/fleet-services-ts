export class AccountTypeDisabledError extends Error {
  readonly code = "account_type_disabled";

  constructor() {
    super("This account type is not available right now.");
    this.name = "AccountTypeDisabledError";
  }
}
