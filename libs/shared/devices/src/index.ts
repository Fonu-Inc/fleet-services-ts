export {
  DEVICE_LIFECYCLE_LABELS,
  DEVICE_LIFECYCLE_ONLINE,
  DEVICE_LIFECYCLE_STATUSES,
  DEVICE_PROVISION_STATUSES,
  DEVICE_STATUSES,
  deviceStatusFromLifecycle,
  isDeviceLifecycleStatus,
  isDeviceProvisionStatus,
  isDeviceStatus,
  lifecycleStatusesFor,
  type DeviceLifecycleStatus,
  type DeviceProvisionStatus,
  type DeviceStatus,
} from "./device-status";

export {
  DEVICE_PROTOCOLS,
  isDeviceProtocol,
  protocolNeedsPort,
  type DeviceProtocol,
} from "./device-installation";

export {
  INSTALLATION_TIME_ZONE,
  lagosDate,
  lagosDayAt,
  lagosDayBounds,
  lagosToday,
  nextCalendarDay,
} from "./lagos-day";

export {
  DEVICE_SETUP_REQUEST_STATUSES,
  DEVICE_SETUP_REQUEST_TRANSITIONS,
  SETUP_REQUEST_APPROVED_STATUSES,
  SETUP_REQUEST_PENDING_STATUSES,
  SETUP_REQUEST_PLATFORM_STATUSES,
  canTransitionSetupRequest,
  type DeviceSetupRequestStatus,
} from "./device-setup-request-status";

export {
  SETUP_REQUEST_CHARGE_KINDS,
  buildSetupRequestCharges,
  readSetupRequestCharges,
  setupRequestChargesView,
  type DeviceSetupRequestCharges,
  type SetupRequestChargeKind,
  type SetupRequestChargeLine,
  type SetupRequestChargesInput,
} from "./device-setup-request-charges";

export * from "./stock-alternatives";
export * from "./device-request-stock";

export { isLuhnValid } from "./imei";

export { VEHICLE_PAPER_TYPES, vehiclePapersPendingSql, type VehiclePaperType } from "./vehicle-papers";

export { hasTypedIpv4, maskEndpoint, revealsEndpoint, type ServerEndpoint } from "./server-endpoint";

export {
  COMMAND_PURPOSES,
  INSTALLER_SETUP_ORDER,
  LOCATION_COMMAND_MESSAGE,
  LOCATION_REDACTED,
  REQUIRED_COMMAND_PURPOSES,
  inferPurpose,
  isCommandPurpose,
  isLocationCommand,
  missingPurposesMessage,
  missingRequiredPurposes,
  purposeLabel,
  purposeOf,
  redactPosition,
  type CommandPurpose,
} from "./command-purpose";
