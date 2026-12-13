import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decryptDocument,
  documentKeyId,
  encryptDocument,
  isEncryptedDocument,
  parseDocumentKeyRing,
  signFileLink,
  verifyFileLink,
} from "@shared/crypto";

const keyA = randomBytes(32).toString("base64");
const keyB = randomBytes(32).toString("base64");
const ring = parseDocumentKeyRing(`k2:${keyB},k1:${keyA}`);
const oldRing = parseDocumentKeyRing(`k1:${keyA}`);
const file = Buffer.from("%PDF-1.7 national id card");
const objectKey = "auth/onboarding-applications/app-1/identification_card-ab.pdf";

describe("document envelope", () => {
  it("round-trips under the active key and leaves no plaintext", () => {
    const sealed = encryptDocument(ring, objectKey, file);
    expect(isEncryptedDocument(sealed)).toBe(true);
    expect(documentKeyId(sealed)).toBe("k2");
    expect(sealed.includes(Buffer.from("national id"))).toBe(false);
    expect(decryptDocument(ring, objectKey, sealed).equals(file)).toBe(true);
  });

  it("uses a fresh data key and nonce for every file", () => {
    expect(encryptDocument(ring, objectKey, file).equals(encryptDocument(ring, objectKey, file))).toBe(false);
  });

  it("still opens files sealed under a retired key", () => {
    expect(decryptDocument(ring, objectKey, encryptDocument(oldRing, objectKey, file)).equals(file)).toBe(true);
  });

  it("refuses a flipped byte, a different object key, a cut tag and an unknown key", () => {
    const sealed = encryptDocument(ring, objectKey, file);
    const flipped = Buffer.from(sealed);
    flipped[flipped.length - 1]! ^= 1;
    expect(() => decryptDocument(ring, objectKey, flipped)).toThrow();
    expect(() => decryptDocument(ring, `${objectKey}x`, sealed)).toThrow();
    expect(() => decryptDocument(ring, objectKey, sealed.subarray(0, 40))).toThrow();
    expect(() => decryptDocument(oldRing, objectKey, sealed)).toThrow(/unknown key id/);
  });

  it("refuses malformed key settings", () => {
    expect(() => parseDocumentKeyRing("")).toThrow();
    expect(() => parseDocumentKeyRing(`k1:${randomBytes(16).toString("base64")}`)).toThrow(/32 bytes/);
    expect(() => parseDocumentKeyRing(`k1:${keyA},k1:${keyB}`)).toThrow(/repeats/);
  });
});

describe("file links", () => {
  const now = Date.UTC(2026, 11, 13);
  const claims = { key: objectKey, exp: now / 1000 + 300, type: "application/pdf" };

  it("verifies a link it signed until it expires", () => {
    const token = signFileLink(ring, claims);
    expect(verifyFileLink(ring, token, now)).toEqual(claims);
    expect(verifyFileLink(ring, token, now + 301_000)).toBeNull();
  });

  it("refuses a link with an edited payload or from another key ring", () => {
    const [id, , mac] = signFileLink(ring, claims).split(".");
    const forged = Buffer.from(JSON.stringify({ ...claims, key: "system/kyc/other" })).toString("base64url");
    expect(verifyFileLink(ring, `${id}.${forged}.${mac}`, now)).toBeNull();
    const other = parseDocumentKeyRing(`k2:${randomBytes(32).toString("base64")}`);
    expect(verifyFileLink(other, signFileLink(ring, claims), now)).toBeNull();
  });
});
