import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { normalizeRole } from "@shared/rbac";
import { isPortal, portalFor, type Portal } from "./platform-actor";
import { decode, encode, hmac, sameString } from "./token-codec";

export const USER_TOKEN_ISSUER = "truckmoov-auth";

export type UserTokenSubject = { id: string; email: string; role: string; tenantId: string };

export type UserTokenClaims = {
  sub: string;
  email: string;
  role: string;
  tenantId: string;
  portal: Portal;
  exp: number;
  /** Issued before tokens were signed with a private key; portal was inferred. */
  legacy: boolean;
};

type Payload = Omit<UserTokenClaims, "legacy"> & { iss?: string; iat?: number };

// DER prefixes for raw 32-byte Ed25519 keys, so env vars hold short base64url strings instead of PEM.
const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

function parseKeyEntry(entry: string): [kid: string, raw: Buffer] {
  const [kid, encoded] = entry.trim().split(":");
  const raw = Buffer.from(encoded ?? "", "base64url");
  if (!kid || raw.length !== 32) {
    throw new Error(`user token key "${kid}" is not kid:base64url of 32 bytes`);
  }
  return [kid, raw];
}

/** Only auth constructs one; every other service holds just the public keys. */
export class UserTokenSigner {
  private readonly key: { kid: string; privateKey: KeyObject } | null;

  /** @param signingKey "kid:base64url" Ed25519 seed; empty signs legacy shared-secret tokens (local runs only). */
  constructor(signingKey: string, private readonly legacySecret: string) {
    if (!signingKey.trim()) {
      this.key = null;
      return;
    }
    const [kid, seed] = parseKeyEntry(signingKey);
    const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
    this.key = { kid, privateKey };
  }

  get signsWithPrivateKey(): boolean {
    return this.key !== null;
  }

  sign(user: UserTokenSubject, ttlSeconds: number, now = Date.now()): string {
    const iat = Math.floor(now / 1000);
    const claims = {
      sub: user.id,
      email: user.email,
      role: user.role,
      tenantId: user.tenantId,
      exp: iat + ttlSeconds,
    };
    if (!this.key) {
      const payload = encode(claims);
      return `${payload}.${hmac(this.legacySecret, payload)}`;
    }
    const header = encode({ alg: "EdDSA", typ: "JWT", kid: this.key.kid });
    const payload = encode({ iss: USER_TOKEN_ISSUER, ...claims, portal: portalFor(user), iat });
    const signature = sign(null, Buffer.from(`${header}.${payload}`), this.key.privateKey);
    return `${header}.${payload}.${signature.toString("base64url")}`;
  }
}

export class UserTokenVerifier {
  private readonly keys = new Map<string, KeyObject>();

  /**
   * @param publicKeys "kid:base64url,..." so a new key can sit next to the old one during rotation.
   * @param legacySecret non-empty also accepts the older shared-secret tokens.
   */
  constructor(publicKeys: string, private readonly legacySecret = "") {
    for (const entry of publicKeys.split(",").filter((e) => e.trim())) {
      const [kid, raw] = parseKeyEntry(entry);
      this.keys.set(kid, createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: "der", type: "spki" }));
    }
  }

  verify(token: string | undefined, now = Date.now()): UserTokenClaims | null {
    const parts = (token ?? "").trim().split(".");
    if (parts.length === 3) return this.verifySigned(parts, now);
    if (parts.length === 2) return this.verifyLegacy(parts, now);
    return null;
  }

  private verifySigned([header, payload, signature]: string[], now: number): UserTokenClaims | null {
    const parsed = decode<{ alg?: string; kid?: string }>(header);
    const key = parsed?.alg === "EdDSA" ? this.keys.get(parsed.kid ?? "") : undefined;
    if (!key) return null;
    if (!verify(null, Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, "base64url"))) return null;
    const claims = decode<Payload>(payload);
    if (claims?.iss !== USER_TOKEN_ISSUER) return null;
    if (!isPortal(claims.portal)) return null;
    return this.complete(claims, false, now);
  }

  private verifyLegacy([payload, signature]: string[], now: number): UserTokenClaims | null {
    if (!this.legacySecret) return null;
    if (!sameString(signature, hmac(this.legacySecret, payload))) return null;
    const claims = decode<Payload>(payload);
    if (!claims) return null;
    return this.complete({ ...claims, portal: portalFor(claims) }, true, now);
  }

  private complete(claims: Payload, legacy: boolean, now: number): UserTokenClaims | null {
    const fields = [claims.sub, claims.email, claims.role, claims.tenantId];
    if (fields.some((field) => typeof field !== "string" || !field)) return null;
    if (typeof claims.exp !== "number" || claims.exp <= Math.floor(now / 1000)) return null;
    return {
      sub: claims.sub,
      email: claims.email,
      // Tokens from before the role collapse act as the role it became.
      role: normalizeRole(claims.role) ?? claims.role,
      tenantId: claims.tenantId,
      portal: claims.portal,
      exp: claims.exp,
      legacy,
    };
  }
}
