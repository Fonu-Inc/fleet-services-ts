/** Ingest protocols a device model can report by. */
export const DEVICE_PROTOCOLS = [
  "TCP",
  "UDP",
  "HTTP",
  "MQTT",
  "WEBSOCKET",
  "SDK",
] as const;

export type DeviceProtocol = (typeof DEVICE_PROTOCOLS)[number];

export function isDeviceProtocol(value: string): value is DeviceProtocol {
  return DEVICE_PROTOCOLS.includes(value as DeviceProtocol);
}

/** Protocols that carry a port. The rest are addressed by URL or by SDK. */
const PORTED_PROTOCOLS: readonly DeviceProtocol[] = ["TCP", "UDP"];

export function protocolNeedsPort(protocol: DeviceProtocol): boolean {
  return PORTED_PROTOCOLS.includes(protocol);
}
