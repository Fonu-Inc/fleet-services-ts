import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';

/** What passkeys are bound to: the portal's address. */
export type RelyingParty = { id: string; origin: string };

/** The parts of a browser's `credential.toJSON()` that are read. All base64url. */
export type PasskeyCredential = {
  id: string;
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    publicKey?: string;
    signature?: string;
    userHandle?: string;
  };
};

export type NewPasskey = { credentialId: string; publicKey: string; signCount: number };

export class PasskeyRejectedError extends Error {}

const USER_PRESENT = 0x01;
const USER_VERIFIED = 0x04;
const HAS_CREDENTIAL = 0x40;

export function relyingParty(portalUrl: string): RelyingParty {
  const { hostname, origin } = new URL(portalUrl);
  return { id: hostname, origin };
}

/** The credential in an untrusted body; the fields only one of the two steps needs are checked there. */
export function readCredential(body: unknown): PasskeyCredential {
  const credential = body as Partial<PasskeyCredential> | null;
  const response = credential?.response as Record<string, unknown> | undefined;
  const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
  if (!text(credential?.id, 1400) || !text(response?.clientDataJSON, 8192) || !text(response?.authenticatorData, 8192)) {
    throw new PasskeyRejectedError('malformed credential');
  }
  return credential as PasskeyCredential;
}

/** The challenge the browser answered, once its type and origin are right. */
export function answeredChallenge(credential: PasskeyCredential, type: 'webauthn.create' | 'webauthn.get', rp: RelyingParty): string {
  let data: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown } | null;
  try {
    data = JSON.parse(bytes(credential.response.clientDataJSON).toString('utf8'));
  } catch {
    throw new PasskeyRejectedError('unreadable client data');
  }
  if (data?.type !== type || data.origin !== rp.origin || data.crossOrigin === true || typeof data.challenge !== 'string') {
    throw new PasskeyRejectedError('client data is for something else');
  }
  return data.challenge;
}

/**
 * A new passkey. No attestation is asked for, so nothing here is signed: the
 * signed-in account vouches for the key the browser hands over.
 */
export function readNewPasskey(credential: PasskeyCredential, rp: RelyingParty): NewPasskey {
  const data = bytes(credential.response.authenticatorData);
  const signCount = checkAuthenticatorData(data, rp, HAS_CREDENTIAL);
  const id = data.subarray(55, 55 + (data.length >= 55 ? data.readUInt16BE(53) : 0));
  if (id.length === 0 || !id.equals(bytes(credential.id))) throw new PasskeyRejectedError('credential id mismatch');
  if (typeof credential.response.publicKey !== 'string') throw new PasskeyRejectedError('no public key');
  const spki = bytes(credential.response.publicKey);
  parseKey(spki);
  return { credentialId: id.toString('base64url'), publicKey: spki.toString('base64url'), signCount };
}

/** Throws unless the stored key signed this sign-in with the person verified. Answers the new sign count. */
export function verifyPasskeySignature(credential: PasskeyCredential, publicKey: string, rp: RelyingParty): number {
  const { authenticatorData, clientDataJSON, signature } = credential.response;
  const data = bytes(authenticatorData);
  const signCount = checkAuthenticatorData(data, rp);
  if (typeof signature !== 'string') throw new PasskeyRejectedError('no signature');
  const signed = Buffer.concat([data, sha256(bytes(clientDataJSON))]);
  if (!verify('sha256', signed, parseKey(bytes(publicKey)), bytes(signature))) throw new PasskeyRejectedError('bad signature');
  return signCount;
}

function checkAuthenticatorData(data: Buffer, rp: RelyingParty, alsoNeeded = 0): number {
  if (data.length < 37 || !data.subarray(0, 32).equals(sha256(rp.id))) throw new PasskeyRejectedError('wrong relying party');
  const needed = USER_PRESENT | USER_VERIFIED | alsoNeeded;
  if ((data[32]! & needed) !== needed) throw new PasskeyRejectedError('the person was not verified');
  return data.readUInt32BE(33);
}

/** ES256 or RS256, the two offered when a passkey is made. */
function parseKey(spki: Buffer): KeyObject {
  let key: KeyObject;
  try {
    key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  } catch {
    throw new PasskeyRejectedError('unreadable public key');
  }
  const { namedCurve, modulusLength = 0 } = key.asymmetricKeyDetails ?? {};
  const allowed = key.asymmetricKeyType === 'ec' ? namedCurve === 'prime256v1' : key.asymmetricKeyType === 'rsa' && modulusLength >= 2048;
  if (!allowed) throw new PasskeyRejectedError('unsupported key');
  return key;
}

const bytes = (value: string) => Buffer.from(value, 'base64url');
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest();
