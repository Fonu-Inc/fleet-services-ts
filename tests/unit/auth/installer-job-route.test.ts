import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { HttpException, Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryInstallationOrderRepository, InMemoryInstallerRepository, InstallerJobRouteUseCase, ValhallaRoadRouter } from "@auth/installation";
import { mapped } from "../../../apps/auth/src/installation-http";

const HERE = { latitude: 6.4541, longitude: 3.3947 };
const MANEUVERS = [
  { type: 2, instruction: "Drive east.", verbal_pre_transition_instruction: "Drive east.", length: 0.7694, time: 110.772, begin_shape_index: 0 },
  {
    type: 26,
    instruction: "Take the 2nd exit.",
    verbal_transition_alert_instruction: "Roundabout ahead.",
    verbal_pre_transition_instruction: "Take the 2nd exit.",
    street_names: ["Allen Avenue", "A1"],
    length: 0.023,
    time: 4.797,
    begin_shape_index: 16,
    roundabout_exit_count: 2,
  },
];
const ANSWER = { trip: { legs: [{ shape: "abc", maneuvers: MANEUVERS }], summary: { length: 21.4, time: 1859.6 } } };

let server: Server;
let reply: { status: number; body: unknown };
let seen: Array<{ url?: string; body: string }>;
let base: string;

beforeEach(async () => {
  reply = { status: 200, body: ANSWER };
  seen = [];
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      seen.push({ url: req.url, body });
      res.writeHead(reply.status, { "content-type": "application/json" }).end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
});

async function harness(overrides: Record<string, unknown> = {}) {
  const installers = new InMemoryInstallerRepository();
  const orders = new InMemoryInstallationOrderRepository();
  for (const id of ["ada", "bola"]) await installers.save({ id, userId: `user-${id}`, status: "active" } as never);
  await orders.save({ id: "job", installerId: "ada", status: "en_route", latitude: 6.6018, longitude: 3.3515, ...overrides } as never);
  const tokens = { resolveAccessToken: (token: string) => ({ id: `user-${token}` }) };
  const routes = new InstallerJobRouteUseCase(tokens as never, installers, orders, new ValhallaRoadRouter({ valhallaUrl: base }));
  return (token = "ada", heading?: number) => mapped(() => routes.execute(token, "job", { ...HERE, heading }));
}

const refusal = (work: Promise<unknown>) =>
  work.then(
    () => { throw new Error("expected a refusal"); },
    (error: HttpException) => ({ status: error.getStatus(), body: error.getResponse() as Record<string, unknown> }),
  );

describe("the driving route to a job", () => {
  it("drives by car from the installer to the job, keeping the position out of the URL", async () => {
    const route = await harness();
    expect(await route()).toEqual({ shape: "abc", shapeEncoding: "polyline6", distanceKm: 21.4, durationSeconds: 1860, turns: [
      { type: 2, text: "Drive east.", spokenAhead: null, spoken: "Drive east.", street: null, distanceMeters: 769, durationSeconds: 111, shapeIndex: 0, roundaboutExit: null },
      { type: 26, text: "Take the 2nd exit.", spokenAhead: "Roundabout ahead.", spoken: "Take the 2nd exit.", street: "Allen Avenue", distanceMeters: 23, durationSeconds: 5, shapeIndex: 16, roundaboutExit: 2 },
    ] });
    expect(seen[0]!.url).toBe("/route");
    expect(JSON.parse(seen[0]!.body)).toMatchObject({
      costing: "auto",
      directions_type: "instructions",
      locations: [{ lat: 6.4541, lon: 3.3947 }, { lat: 6.6018, lon: 3.3515 }],
    });
  });

  it("starts in the direction of travel when the app knows it", async () => {
    await (await harness())("ada", 359.7);
    expect(JSON.parse(seen[0]!.body).locations).toEqual([{ lat: 6.4541, lon: 3.3947, heading: 0, heading_tolerance: 60 }, { lat: 6.6018, lon: 3.3515 }]);
  });

  it("answers another installer's job like a missing one", async () => {
    expect((await refusal((await harness())("bola"))).status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it.each(["assigned", "issue_reported", "completed", "cancelled"])("has no route for a job that is %s", async (status) => {
    expect((await refusal((await harness({ status }))())).status).toBe(409);
  });

  it.each(["scheduled", "overdue", "in_progress"])("has a route for a job that is %s", async (status) => {
    await expect((await harness({ status }))()).resolves.toMatchObject({ shape: "abc" });
  });

  it("says which part is missing when there is no route", async () => {
    expect(await refusal((await harness({ latitude: null, longitude: null }))())).toMatchObject({ status: 422, body: { code: "job_position_missing" } });
    reply = { status: 400, body: { error_code: 442 } };
    expect(await refusal((await harness())())).toMatchObject({ status: 422, body: { code: "no_route" } });
  });

  it("answers 503 when the routing engine fails or is down, without logging the position", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const route = await harness();
    reply = { status: 500, body: {} };
    expect((await refusal(route())).status).toBe(503);
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    expect((await refusal(route())).status).toBe(503);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/6\.4541|3\.3947/);
  });

  it("limits each installer to six quick requests", async () => {
    const route = await harness();
    for (let i = 0; i < 6; i++) await route();
    const refused = await refusal(route());
    expect(refused.status).toBe(429);
    expect(refused.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(seen).toHaveLength(6);
  });
});
