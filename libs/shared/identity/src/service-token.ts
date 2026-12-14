import { Logger } from "@nestjs/common";
import { createPublicKey, verify, type JsonWebKey, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:https";
import { join } from "node:path";
import { SYSTEM_TENANT_ID } from "./platform-actor";
import { decode, encode, hmac, sameString } from "./token-codec";

export const SERVICE_TOKEN_HEADER = "x-service-token";
export const ACTING_FOR_TENANT_HEADER = "x-acting-for-tenant";
export const ACTING_FOR_USER_HEADER = "x-acting-for-user";

const SERVICE_ACCOUNT_PREFIX = "system:serviceaccount:";
const DEV_ISSUER = "truckmoov-dev";
const DEV_TOKEN_SECONDS = 300;
const CLUSTER_API = "https://kubernetes.default.svc";
const SERVICE_ACCOUNT_DIR = "/var/run/secrets/kubernetes.io/serviceaccount";
const KEY_REFRESH_MS = 60_000;
const KEY_RETRY_MS = 5_000;
// Short enough that kubelet token rotation is picked up well before expiry.
const FILE_TOKEN_TTL_MS = 30_000;

export type ActingFor = {
  tenantId?: string;
  userId?: string;
  /** The role the call used to impersonate; sent only while receivers still accept the older tokens. */
  legacyRole?: string;
};

export type ServiceIdentityConfig = {
  /** The name other services know this one by. */
  self: string;
  tokenDir: string;
  /** Stands in for cluster tokens outside the cluster only. */
  devSecret: string;
  /** Non-empty while the compatibility window is open. */
  legacySecret: string;
};

function inCluster(): boolean {
  return Boolean(process.env.KUBERNETES_SERVICE_HOST);
}

// Refused inside the cluster, so a leaked dev secret cannot impersonate a service there.
function devSecretOutsideCluster(secret: string): string {
  return inCluster() ? "" : secret.trim();
}

/** In the cluster each pod holds one kubelet-rotated service account token per callee. */
export class ServiceCaller {
  private readonly devSecret: string;
  private readonly fileTokens = new Map<string, { token: string; expiresAt: number }>();

  constructor(private readonly config: ServiceIdentityConfig) {
    this.devSecret = devSecretOutsideCluster(config.devSecret);
  }

  /** Headers for a call to callee, or null when this process cannot identify itself. */
  headers(callee: string, on: ActingFor = {}): Record<string, string> | null {
    // A named but empty tenant is a caller bug, not a platform call.
    if (on.tenantId !== undefined && !on.tenantId.trim()) return null;
    const token = this.tokenFor(callee);
    const legacy = this.legacyToken(on);
    if (!token && !legacy) return null;
    const headers: Record<string, string> = {};
    if (token) headers[SERVICE_TOKEN_HEADER] = token;
    if (on.tenantId?.trim()) headers[ACTING_FOR_TENANT_HEADER] = on.tenantId.trim();
    if (on.userId?.trim()) headers[ACTING_FOR_USER_HEADER] = on.userId.trim();
    if (legacy) headers.authorization = `Bearer ${legacy}`;
    return headers;
  }

  private tokenFor(callee: string): string {
    const hit = this.fileTokens.get(callee);
    if (hit && Date.now() < hit.expiresAt) return hit.token;
    try {
      const token = readFileSync(join(this.config.tokenDir, callee, "token"), "utf8").trim();
      this.fileTokens.set(callee, { token, expiresAt: Date.now() + FILE_TOKEN_TTL_MS });
      return token;
    } catch {
      if (!this.devSecret) return "";
    }
    const payload = encode({
      iss: DEV_ISSUER,
      sub: `${SERVICE_ACCOUNT_PREFIX}dev:${this.config.self}`,
      aud: [callee],
      exp: Math.floor(Date.now() / 1000) + DEV_TOKEN_SECONDS,
    });
    return `${payload}.${hmac(this.devSecret, payload)}`;
  }

  private legacyToken(on: ActingFor): string {
    const secret = this.config.legacySecret.trim();
    const tenantId = on.tenantId?.trim() || SYSTEM_TENANT_ID;
    if (!secret || !on.legacyRole) return "";
    const payload = encode({
      sub: `${this.config.self}-service`,
      email: `${this.config.self}-service@truckmoov.local`,
      role: on.legacyRole,
      tenantId,
      exp: Math.floor(Date.now() / 1000) + DEV_TOKEN_SECONDS,
    });
    return `${payload}.${hmac(secret, payload)}`;
  }
}

type ServiceTokenPayload = { iss?: string; sub?: string; aud?: string | string[]; exp?: number; nbf?: number };
type ClusterJwk = JsonWebKey & { kid?: string };

/** namespace is this pod's own: only service accounts from it are callers. */
export type ClusterKeySource = () => Promise<{ issuer: string; namespace: string; keys: ClusterJwk[] }>;

export class ServiceTokenVerifier {
  private readonly devSecret: string;
  private keys = new Map<string, KeyObject>();
  private issuer = "";
  private namespace = "";
  private fetchedAt = 0;
  private loading?: Promise<void>;
  private readonly logger = new Logger(ServiceTokenVerifier.name);

  constructor(
    private readonly self: string,
    devSecret: string,
    private readonly clusterKeys: ClusterKeySource | null = inCluster() ? fetchClusterKeys : null,
  ) {
    this.devSecret = devSecretOutsideCluster(devSecret);
  }

  async verify(token: string | undefined): Promise<string | null> {
    const parts = (token ?? "").trim().split(".");
    if (parts.length === 3 && this.clusterKeys) {
      const payload = await this.verifyCluster(parts);
      return payload ? this.caller(payload, this.namespace) : null;
    }
    if (parts.length === 2 && this.devSecret) {
      if (!sameString(parts[1], hmac(this.devSecret, parts[0]))) return null;
      const payload = decode<ServiceTokenPayload>(parts[0]);
      return payload?.iss === DEV_ISSUER ? this.caller(payload, "dev") : null;
    }
    return null;
  }

  private async verifyCluster([header, payload, signature]: string[]): Promise<ServiceTokenPayload | null> {
    const parsed = decode<{ alg?: string; kid?: string }>(header);
    if (parsed?.alg !== "RS256") return null;
    const key = await this.keyFor(parsed.kid ?? "");
    if (!key) return null;
    const valid = verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, "base64url"));
    const claims = valid ? decode<ServiceTokenPayload>(payload) : null;
    return claims?.iss === this.issuer ? claims : null;
  }

  // Refetches for an unseen kid at most once a minute; a failed fetch retries after a few seconds.
  private async keyFor(kid: string): Promise<KeyObject | undefined> {
    if (this.keys.has(kid) || !this.clusterKeys) return this.keys.get(kid);
    if (!this.loading && Date.now() - this.fetchedAt >= KEY_REFRESH_MS) {
      this.loading = this.load(this.clusterKeys).finally(() => {
        this.loading = undefined;
      });
    }
    await this.loading;
    return this.keys.get(kid);
  }

  private async load(source: ClusterKeySource): Promise<void> {
    this.fetchedAt = Date.now();
    try {
      const { issuer, namespace, keys } = await source();
      this.issuer = issuer;
      this.namespace = namespace;
      this.keys = new Map(keys.filter((k) => k.kty === "RSA").map((k) => [k.kid ?? "", createPublicKey({ key: k, format: "jwk" })]));
    } catch (error) {
      this.fetchedAt = Date.now() - KEY_REFRESH_MS + KEY_RETRY_MS;
      this.logger.warn(`service_token_keys_unavailable:${error instanceof Error ? error.message : "unknown"}`);
    }
  }

  private caller(payload: ServiceTokenPayload, namespace: string): string | null {
    const now = Math.floor(Date.now() / 1000);
    const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (typeof payload.exp !== "number" || payload.exp <= now || (payload.nbf ?? 0) > now) return null;
    if (!audience.includes(this.self)) return null;
    const account = payload.sub?.startsWith(SERVICE_ACCOUNT_PREFIX) ? payload.sub.slice(SERVICE_ACCOUNT_PREFIX.length) : "";
    const [ns, name] = account.split(":");
    return namespace && ns === namespace && name ? name : null;
  }
}

function getJson<T>(path: string, token: string, ca: Buffer): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = request(`${CLUSTER_API}${path}`, { headers: { authorization: `Bearer ${token}` }, ca, timeout: 5000 }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => {
        if (res.statusCode !== 200) return reject(new Error(`${path}: ${res.statusCode}`));
        try {
          resolve(JSON.parse(body) as T);
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error(`${path}: timeout`)));
    req.end();
  });
}

async function fetchClusterKeys(): Promise<{ issuer: string; namespace: string; keys: ClusterJwk[] }> {
  const token = readFileSync(join(SERVICE_ACCOUNT_DIR, "token"), "utf8").trim();
  const namespace = readFileSync(join(SERVICE_ACCOUNT_DIR, "namespace"), "utf8").trim();
  const ca = readFileSync(join(SERVICE_ACCOUNT_DIR, "ca.crt"));
  const discovery = await getJson<{ issuer: string }>("/.well-known/openid-configuration", token, ca);
  const jwks = await getJson<{ keys: ClusterJwk[] }>("/openid/v1/jwks", token, ca);
  return { issuer: discovery.issuer, namespace, keys: jwks.keys };
}

export type IdentitySettings = {
  identity: { legacySecret: string; serviceTokenDir: string; serviceAuthDevSecret: string };
};

export function createServiceCaller(config: IdentitySettings, self: string): ServiceCaller {
  const { serviceTokenDir, serviceAuthDevSecret, legacySecret } = config.identity;
  return new ServiceCaller({ self, tokenDir: serviceTokenDir, devSecret: serviceAuthDevSecret, legacySecret });
}

export function createServiceTokenVerifier(config: IdentitySettings, self: string): ServiceTokenVerifier {
  return new ServiceTokenVerifier(self, config.identity.serviceAuthDevSecret);
}
