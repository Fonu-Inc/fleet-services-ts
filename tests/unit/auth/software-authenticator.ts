import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const b64 = (value: Buffer | string) => Buffer.from(value).toString('base64url');
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest();

/** Answers WebAuthn options the way a browser does, with every checked part overridable. */
export function softwareAuthenticator(kind: 'ec' | 'rsa' = 'ec') {
  const { publicKey, privateKey } = kind === 'ec'
    ? generateKeyPairSync('ec', { namedCurve: 'P-256' })
    : generateKeyPairSync('rsa', { modulusLength: 2048 });
  const id = randomBytes(32);
  let userHandle = '';
  let count = 0;

  type Bend = { origin?: string; rpId?: string; flags?: number; signCount?: number; type?: string; userHandle?: string };
  const clientData = (type: string, challenge: string, origin: string) => b64(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const header = (rpId: string, flags: number, signCount: number) => {
    const tail = Buffer.alloc(5);
    tail[0] = flags;
    tail.writeUInt32BE(signCount, 1);
    return Buffer.concat([sha256(rpId), tail]);
  };

  return {
    id: b64(id),
    create(options: { challenge: string; rp: { id: string }; user: { id: string } }, origin: string, bend: Bend = {}) {
      userHandle = options.user.id;
      const length = Buffer.alloc(2);
      length.writeUInt16BE(id.length);
      const data = Buffer.concat([header(bend.rpId ?? options.rp.id, bend.flags ?? 0x45, 0), Buffer.alloc(16), length, id, randomBytes(40)]);
      return {
        id: b64(id), rawId: b64(id), type: 'public-key', clientExtensionResults: {},
        response: {
          clientDataJSON: clientData(bend.type ?? 'webauthn.create', options.challenge, bend.origin ?? origin),
          authenticatorData: b64(data),
          publicKey: b64(publicKey.export({ format: 'der', type: 'spki' })),
        },
      };
    },
    get(options: { challenge: string; rpId: string }, origin: string, bend: Bend = {}) {
      count = bend.signCount ?? count + 1;
      const data = header(bend.rpId ?? options.rpId, bend.flags ?? 0x05, count);
      const clientDataJSON = clientData(bend.type ?? 'webauthn.get', options.challenge, bend.origin ?? origin);
      const signature = sign('sha256', Buffer.concat([data, sha256(Buffer.from(clientDataJSON, 'base64url'))]), privateKey);
      return {
        id: b64(id), rawId: b64(id), type: 'public-key', clientExtensionResults: {},
        response: { clientDataJSON, authenticatorData: b64(data), signature: b64(signature), userHandle: bend.userHandle ?? userHandle },
      };
    },
  };
}
