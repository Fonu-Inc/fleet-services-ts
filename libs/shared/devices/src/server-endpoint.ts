/** The tracking server's address and port: Fonu staff see them, installers and customers never do. */
export type ServerEndpoint = { host: string | null; port: number | null; ports?: number[] };

const TYPED_IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;
const SERVER_SETTING = /\bSERVER\s*,/i;

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const portPattern = (port: number, flags = "") => new RegExp(`(^|\\D)${port}(?=\\D|$)`, flags);
const portsOf = (endpoint: ServerEndpoint) => [...new Set([endpoint.port, ...(endpoint.ports ?? [])])].filter((p): p is number => !!p);

export function hasTypedIpv4(text: string): boolean {
  return TYPED_IPV4.test(text);
}

/** True when the text would show the server address or a port: either value, any IPv4 address, or a SERVER setting. */
export function revealsEndpoint(text: string | null | undefined, endpoint: ServerEndpoint): boolean {
  if (!text) return false;
  if (TYPED_IPV4.test(text) || SERVER_SETTING.test(text)) return true;
  if (endpoint.host && text.toLowerCase().includes(endpoint.host.toLowerCase())) return true;
  return portsOf(endpoint).some((port) => portPattern(port).test(text));
}

/** Puts the placeholders back where a saved command or note spells out the address or a port. */
export function maskEndpoint(text: string, endpoint: ServerEndpoint): string {
  let out = text;
  if (endpoint.host) out = out.replace(new RegExp(escaped(endpoint.host), "gi"), "{server_address}");
  for (const port of portsOf(endpoint)) out = out.replace(portPattern(port, "g"), "$1{server_port}");
  return out;
}
