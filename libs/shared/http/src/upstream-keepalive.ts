import type { Server } from "node:http";

// Kong keeps idle upstream connections for 60s; Node's default 5s makes it reuse ones Node has just closed.
export const UPSTREAM_KEEPALIVE_MS = 65_000;
// Kong reaches pods through the ClusterIP, so a connection stays on one pod; recycling lets new pods get traffic.
export const MAX_REQUESTS_PER_UPSTREAM_SOCKET = 100;

export function outlastProxyKeepAlive(server: Server): void {
  server.keepAliveTimeout = UPSTREAM_KEEPALIVE_MS;
  server.headersTimeout = UPSTREAM_KEEPALIVE_MS + 1_000;
  server.maxRequestsPerSocket = MAX_REQUESTS_PER_UPSTREAM_SOCKET;
}
