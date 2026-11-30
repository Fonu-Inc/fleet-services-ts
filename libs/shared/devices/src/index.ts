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
  isDeviceSetupRequestStatus,
  type DeviceSetupRequestStatus,
} from "./device-setup-request-status";

export {
  SETUP_REQUEST_CHARGE_KINDS,
  buildSetupRequestCharges,
  readSetupRequestCharges,
  setupRequestChargesView,
  type DeviceSetupRequestCharges,
  type DeviceSetupRequestChargesView,
  type SetupRequestChargeKind,
  type SetupRequestChargeLine,
  type SetupRequestChargesInput,
} from "./device-setup-request-charges";

export {
  TEST_TELEMETRY_DISABLED_MESSAGE,
  TEST_TELEMETRY_IMEI,
  testTelemetryEnabled,
  testTelemetryNote,
} from "./test-telemetry";

export * from "./stock-alternatives";
export * from "./device-request-stock";
export { freePlatformStockSql } from "./free-platform-stock";

export { isLuhnValid } from "./imei";
