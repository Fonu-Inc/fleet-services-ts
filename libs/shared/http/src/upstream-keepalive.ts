import type { Server } from "node:http";

// Kong keeps idle upstream connections for 60s; Node's default 5s makes it reuse ones Node has just closed.
export const UPSTREAM_KEEPALIVE_MS = 65_000;

export function outlastProxyKeepAlive(server: Server): void {
  server.keepAliveTimeout = UPSTREAM_KEEPALIVE_MS;
  server.headersTimeout = UPSTREAM_KEEPALIVE_MS + 1_000;
}
