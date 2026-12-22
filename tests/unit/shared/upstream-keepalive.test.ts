import { Agent, createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { outlastProxyKeepAlive } from "@shared/http";

describe("outlastProxyKeepAlive", () => {
  it("keeps idle connections longer than Kong's 60s upstream keepalive", () => {
    const server = createServer();
    outlastProxyKeepAlive(server);
    expect(server.keepAliveTimeout).toBeGreaterThan(60_000);
    expect(server.headersTimeout).toBeGreaterThan(server.keepAliveTimeout);
    expect(server.maxRequestsPerSocket).toBeGreaterThan(0);
  });

  it("moves a kept-alive client to a new socket at the request limit without failing a request", async () => {
    const server = createServer((_req, res) => res.end("ok"));
    outlastProxyKeepAlive(server);
    server.maxRequestsPerSocket = 3;
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const sockets = new Set<unknown>();
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      await new Promise<void>((resolve, reject) => {
        const req = request({ port: (server.address() as AddressInfo).port, agent, path: "/" }, (res) => {
          statuses.push(res.statusCode ?? 0);
          sockets.add(req.socket);
          res.resume();
          res.on("end", resolve);
        });
        req.on("error", reject);
        req.end();
      });
    }
    agent.destroy();
    server.close();
    expect(statuses).toEqual(Array(7).fill(200));
    expect(sockets.size).toBe(3);
  });
});
