import { isIP } from "node:net";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata",
  "instance-data",
]);

/**
 * SSRF guard for tenant-supplied hosts. DNS is not resolved here, so the connecting code must re-check
 * the resolved address.
 */
export function isPubliclyRoutableHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;
  if (BLOCKED_HOSTNAMES.has(host)) return false;

  if (host.includes("/") || host.includes(" ") || host.includes("@")) return false;

  const ipVersion = isIP(host);
  if (ipVersion) return isPubliclyRoutableIp(host, ipVersion);

  // A single label is a local name on most resolvers.
  return host.includes(".");
}

export function isPubliclyRoutableIp(address: string, ipVersion: number = isIP(address)): boolean {
  if (ipVersion === 4) return isPublicIpv4(address);
  if (ipVersion === 6) return isPublicIpv6(address);
  return false;
}

function isPublicIpv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => Number.isNaN(octet))) return false;
  const [first, second] = octets;

  if (first === 127) return false; // loopback
  if (first === 10) return false; // private
  if (first === 172 && second >= 16 && second <= 31) return false; // private
  if (first === 192 && second === 168) return false; // private
  if (first === 169 && second === 254) return false; // link-local, incl. cloud metadata
  if (first === 100 && second >= 64 && second <= 127) return false; // carrier-grade NAT
  if (first === 0) return false; // "this network"
  if (first >= 224) return false; // multicast and reserved

  return true;
}

function isPublicIpv6(address: string): boolean {
  const normalized = address.toLowerCase();
  if (normalized === "::1" || normalized === "::") return false; // loopback, unspecified
  if (normalized.startsWith("fe80:")) return false; // link-local
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) return false; // unique local
  // An IPv4 address inside an IPv6 literal must not bypass the IPv4 rules.
  const mapped = normalized.match(/(?:^|:)((?:\d{1,3}\.){3}\d{1,3})$/);
  if (mapped?.[1]) return isPublicIpv4(mapped[1]);

  return true;
}

const ALLOWED_MAIL_PORTS = new Set([25, 143, 465, 587, 993, 2525]);

export function isMailPort(port: number): boolean {
  return Number.isInteger(port) && ALLOWED_MAIL_PORTS.has(port);
}
