export class MaintenanceModeError extends Error {
  readonly code = "maintenance_mode";

  constructor() {
    super("The platform is under maintenance. Please try again later.");
    this.name = "MaintenanceModeError";
  }
}
