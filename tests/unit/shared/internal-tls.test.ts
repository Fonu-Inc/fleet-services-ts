import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createSecureServer, get as secureGet } from "node:https";
import { get, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { internalTls, plainMirror } from "@shared/http";
import { natsServer } from "@shared/eventbus";

const dir = mkdtempSync(join(tmpdir(), "internal-tls-"));
let secure: Server;
let plain: Server;

const portOf = (server: Server) => (server.address() as AddressInfo).port;
const bodyOf = (request: (done: (res: IncomingMessage) => void) => { on(e: "error", f: (x: Error) => void): unknown }) =>
  new Promise<string>((resolve, reject) => {
    request((res) => res.on("data", (chunk) => resolve(String(chunk)))).on("error", reject);
  });

beforeAll(async () => {
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", join(dir, "tls.key"), "-out", join(dir, "tls.crt")], { stdio: "ignore" });
  process.env.TLS_DIR = dir;
  secure = createSecureServer(internalTls()!, (_req, res) => res.end("same handler")) as unknown as Server;
  plain = plainMirror(secure);
  await Promise.all([secure, plain].map((s) => new Promise<void>((done) => s.listen(0, "localhost", done))));
});

afterAll(() => {
  delete process.env.TLS_DIR;
  secure.close();
  plain.close();
  rmSync(dir, { recursive: true });
});

describe("internal TLS", () => {
  it("answers a caller that trusts the authority and refuses one that does not", async () => {
    const url = `https://localhost:${portOf(secure)}`;
    await expect(bodyOf((done) => secureGet(url, { ca: readFileSync(join(dir, "tls.crt")) }, done))).resolves.toBe("same handler");
    await expect(bodyOf((done) => secureGet(url, done))).rejects.toThrow(/self-signed/);
  });

  it("gives the plain port the same handler during the move", async () => {
    await expect(bodyOf((done) => get(`http://localhost:${portOf(plain)}`, done))).resolves.toBe("same handler");
  });

  it("demands encryption from NATS only for a tls:// address", () => {
    expect(natsServer("tls://nats:4222")).toEqual({ servers: "tls://nats:4222", tls: {} });
    expect(natsServer("nats://nats:4222")).toEqual({ servers: "nats://nats:4222", tls: null });
  });
});
