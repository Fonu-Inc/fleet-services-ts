import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { INestApplication } from "@nestjs/common";
import { outlastProxyKeepAlive } from "./upstream-keepalive";

const TLS_PORT = 8443;

/** This pod's certificate, for NestFactory's httpsOptions. Undefined outside the cluster, which leaves plain HTTP. */
export function internalTls(): { cert: Buffer; key: Buffer } | undefined {
  const dir = process.env.TLS_DIR;
  return dir ? { cert: readFileSync(`${dir}/tls.crt`), key: readFileSync(`${dir}/tls.key`) } : undefined;
}

export async function listen(app: INestApplication, plainPort: number): Promise<void> {
  const server = app.getHttpServer() as Server;
  outlastProxyKeepAlive(server);
  if (!process.env.TLS_DIR) {
    await app.listen(plainPort);
    return;
  }
  await app.listen(process.env.TLS_PORT ?? TLS_PORT);
  if (process.env.PLAIN_HTTP === "true") plainMirror(server).listen(plainPort);
}

// shortcut: only for the move to TLS, while some callers still use the plain port; delete with PLAIN_HTTP afterwards.
export function plainMirror(server: Server): Server {
  const plain = createServer((req, res) => server.emit("request", req, res));
  plain.on("upgrade", (req, socket, head) => server.emit("upgrade", req, socket, head));
  outlastProxyKeepAlive(plain);
  return plain;
}
