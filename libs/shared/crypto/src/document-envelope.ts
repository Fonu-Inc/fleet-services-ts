import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const MAGIC = Buffer.from("TMDE");
const VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const KEY_ID = /^[\w-]{1,32}$/;

export type DocumentKeyRing = { activeId: string; keys: ReadonlyMap<string, Buffer> };

export class DocumentDecryptionError extends Error {
  constructor(reason: string) {
    super(`Document could not be decrypted: ${reason}`);
  }
}

/** `id:base64key,id:base64key`, the first entry encrypts, every entry decrypts. */
export function parseDocumentKeyRing(raw: string): DocumentKeyRing {
  const keys = new Map<string, Buffer>();
  for (const entry of raw.split(",").map((part) => part.trim()).filter(Boolean)) {
    const at = entry.indexOf(":");
    const id = entry.slice(0, at);
    const key = Buffer.from(entry.slice(at + 1), "base64");
    if (at < 1 || !KEY_ID.test(id)) throw new Error("DOCUMENT_ENCRYPTION_KEYS entries must look like id:base64key");
    if (key.length !== KEY_BYTES) throw new Error(`DOCUMENT_ENCRYPTION_KEYS key ${id} must decode to exactly 32 bytes`);
    if (keys.has(id)) throw new Error(`DOCUMENT_ENCRYPTION_KEYS repeats key id ${id}`);
    keys.set(id, key);
  }
  const activeId = keys.keys().next().value;
  if (!activeId) throw new Error("DOCUMENT_ENCRYPTION_KEYS has no keys");
  return { activeId, keys };
}

export function isEncryptedDocument(bytes: Buffer): boolean {
  return bytes.length > MAGIC.length && bytes.subarray(0, MAGIC.length).equals(MAGIC);
}

/** The key id an encrypted document was sealed under, or null for a plain one. */
export function documentKeyId(bytes: Buffer): string | null {
  if (!isEncryptedDocument(bytes)) return null;
  const idLength = bytes[MAGIC.length + 1] ?? 0;
  const start = MAGIC.length + 2;
  return bytes.subarray(start, start + idLength).toString("utf8");
}

function aadFor(keyId: string, objectKey: string): Buffer {
  return Buffer.from(`TMDE${VERSION}|${keyId}|${objectKey}`);
}

function seal(key: Buffer, plaintext: Buffer, aad: Buffer) {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { nonce, tag: cipher.getAuthTag(), body };
}

function open(key: Buffer, nonce: Buffer, tag: Buffer, body: Buffer, aad: Buffer): Buffer {
  const decipher = createDecipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new DocumentDecryptionError("authentication failed");
  }
}

/**
 * Seals one file under a fresh data key, itself sealed under the active master
 * key. The object key is bound in, so the bytes only open at the key they were
 * written to.
 */
export function encryptDocument(ring: DocumentKeyRing, objectKey: string, plaintext: Buffer): Buffer {
  const keyId = ring.activeId;
  const aad = aadFor(keyId, objectKey);
  const dataKey = randomBytes(KEY_BYTES);
  const wrapped = seal(ring.keys.get(keyId)!, dataKey, aad);
  const data = seal(dataKey, plaintext, aad);
  const id = Buffer.from(keyId, "utf8");
  return Buffer.concat([
    MAGIC,
    Buffer.from([VERSION, id.length]),
    id,
    wrapped.nonce,
    wrapped.body,
    wrapped.tag,
    data.nonce,
    data.tag,
    data.body,
  ]);
}

export function decryptDocument(ring: DocumentKeyRing, objectKey: string, bytes: Buffer): Buffer {
  if (!isEncryptedDocument(bytes)) throw new DocumentDecryptionError("not an encrypted document");
  if (bytes[MAGIC.length] !== VERSION) throw new DocumentDecryptionError("unknown format version");
  const keyId = documentKeyId(bytes)!;
  const master = ring.keys.get(keyId);
  if (!master) throw new DocumentDecryptionError(`unknown key id ${keyId}`);

  let at = MAGIC.length + 2 + Buffer.byteLength(keyId);
  const take = (length: number) => {
    const part = bytes.subarray(at, at + length);
    if (part.length !== length) throw new DocumentDecryptionError("truncated");
    at += length;
    return part;
  };
  const wrapNonce = take(NONCE_BYTES);
  const wrappedKey = take(KEY_BYTES);
  const wrapTag = take(TAG_BYTES);
  const dataNonce = take(NONCE_BYTES);
  const dataTag = take(TAG_BYTES);
  const body = bytes.subarray(at);

  const aad = aadFor(keyId, objectKey);
  const dataKey = open(master, wrapNonce, wrapTag, wrappedKey, aad);
  return open(dataKey, dataNonce, dataTag, body, aad);
}

export type FileLinkClaims = {
  key: string;
  /** Unix seconds. */
  exp: number;
  type?: string;
  disposition?: string;
};

function linkKey(master: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), "truckmoov file link", KEY_BYTES));
}

function mac(master: Buffer, payload: string): Buffer {
  return createHmac("sha256", linkKey(master)).update(payload).digest();
}

/** `keyId.payload.mac`, URL safe. Grants one read of one object until `exp`. */
export function signFileLink(ring: DocumentKeyRing, claims: FileLinkClaims): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signed = `${ring.activeId}.${payload}`;
  return `${signed}.${mac(ring.keys.get(ring.activeId)!, signed).toString("base64url")}`;
}

export function verifyFileLink(ring: DocumentKeyRing, token: string, nowMs = Date.now()): FileLinkClaims | null {
  const [keyId, payload, signature, extra] = token.split(".");
  if (!keyId || !payload || !signature || extra !== undefined) return null;
  const master = ring.keys.get(keyId);
  if (!master) return null;
  const expected = mac(master, `${keyId}.${payload}`);
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let claims: FileLinkClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as FileLinkClaims;
  } catch {
    return null;
  }
  if (typeof claims.key !== "string" || typeof claims.exp !== "number") return null;
  return claims.exp * 1000 > nowMs ? claims : null;
}
