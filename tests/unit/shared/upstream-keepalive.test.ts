import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { outlastProxyKeepAlive } from "@shared/http";

describe("outlastProxyKeepAlive", () => {
  it("keeps idle connections longer than Kong's 60s upstream keepalive", () => {
    const server = createServer();
    outlastProxyKeepAlive(server);
    expect(server.keepAliveTimeout).toBeGreaterThan(60_000);
    expect(server.headersTimeout).toBeGreaterThan(server.keepAliveTimeout);
  });
});
