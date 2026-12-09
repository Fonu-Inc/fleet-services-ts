/** A refused password change, with the form field it belongs to. */
export class IncorrectCurrentPasswordError extends Error {
  constructor(
    message = "Your current password is incorrect",
    readonly field: "currentPassword" | "newPassword" = "currentPassword",
  ) {
    super(message);
    this.name = "IncorrectCurrentPasswordError";
  }
}
