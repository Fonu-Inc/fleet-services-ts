import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { AppConfigService, NodeEnv } from '@shared/config';
import {
  decryptDocument,
  documentKeyId,
  encryptDocument,
  isEncryptedDocument,
  parseDocumentKeyRing,
  signFileLink,
  verifyFileLink,
  type DocumentKeyRing,
  type FileLinkClaims,
} from '@shared/crypto';
import { ObjectStorageService, type GetObjectUrlInput, type PutObjectInput } from '@shared/object-storage';
import { currentRequestContext } from './request-context';

export const FILE_LINK_PATH = '/auth/files';
const DEFAULT_LINK_TTL_SECONDS = 300;

export class DocumentEncryptionNotConfiguredError extends Error {
  constructor() {
    super('DOCUMENT_ENCRYPTION_KEYS is not set, so identity documents cannot be stored');
  }
}

/**
 * Identity and KYC files, encrypted before they reach the bucket.
 *
 * Same calls as ObjectStorageService so a use case swaps one for the other.
 * Links point at this API, which decrypts, instead of at the bucket, which
 * only ever holds ciphertext.
 */
@Injectable()
export class EncryptedDocumentStore implements OnModuleInit {
  private readonly logger = new Logger(EncryptedDocumentStore.name);
  private ring: DocumentKeyRing | null = null;

  constructor(
    @Inject(ObjectStorageService) private readonly storage: ObjectStorageService,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  onModuleInit(): void {
    const raw = this.config.documentEncryptionKeys;
    if (raw) {
      this.ring = parseDocumentKeyRing(raw);
      return;
    }
    if (this.config.app.env === NodeEnv.Production) throw new DocumentEncryptionNotConfiguredError();
    this.logger.warn('DOCUMENT_ENCRYPTION_KEYS is not set: identity document uploads will fail');
  }

  private keys(): DocumentKeyRing {
    if (!this.ring) {
      const raw = this.config.documentEncryptionKeys;
      if (!raw) throw new DocumentEncryptionNotConfiguredError();
      this.ring = parseDocumentKeyRing(raw);
    }
    return this.ring;
  }

  async putObject(input: PutObjectInput): Promise<string> {
    const body = Buffer.isBuffer(input.body) ? input.body : Buffer.from(input.body);
    return this.storage.putObject({
      key: input.key,
      body: encryptDocument(this.keys(), input.key, body),
      contentType: 'application/octet-stream',
      visibility: 'private',
    });
  }

  async getObject(key: string, _visibility: 'private' | 'public' = 'private'): Promise<Buffer> {
    const bytes = await this.storage.getObject(key, 'private');
    // shortcut: files from before encryption are served as stored, drop once the backfill reports none left.
    if (!isEncryptedDocument(bytes)) return bytes;
    return decryptDocument(this.keys(), key, bytes);
  }

  deleteObject(key: string, _visibility: 'private' | 'public' = 'private'): Promise<void> {
    return this.storage.deleteObject(key, 'private');
  }

  /** A short-lived link to this API's file route. Absolute when made during a request. */
  async createPresignedDownloadUrl(input: GetObjectUrlInput): Promise<string> {
    const token = signFileLink(this.keys(), {
      key: input.key,
      exp: Math.floor(Date.now() / 1000) + (input.expiresIn ?? DEFAULT_LINK_TTL_SECONDS),
      ...(input.responseContentType ? { type: input.responseContentType } : {}),
      ...(input.responseContentDisposition ? { disposition: input.responseContentDisposition } : {}),
    });
    return `${currentRequestContext()?.origin ?? ''}${FILE_LINK_PATH}/${token}`;
  }

  verifyLink(token: string): FileLinkClaims | null {
    return verifyFileLink(this.keys(), token);
  }

  /**
   * Re-seals a plain or old-key file under the active key. False when it was already current.
   * shortcut: a delete landing between the read and the write brings the file back; add a conditional put if retention sweeps start racing this.
   */
  async reseal(key: string): Promise<boolean> {
    const stored = await this.storage.getObject(key, 'private');
    const ring = this.keys();
    if (documentKeyId(stored) === ring.activeId) return false;
    const plain = isEncryptedDocument(stored) ? decryptDocument(ring, key, stored) : stored;
    const sealed = encryptDocument(ring, key, plain);
    await this.storage.putObject({ key, body: sealed, contentType: 'application/octet-stream', visibility: 'private' });
    const check = await this.storage.getObject(key, 'private');
    if (!decryptDocument(ring, key, check).equals(plain)) throw new Error(`reseal_verify_failed:${key}`);
    return true;
  }

  listKeys(prefix: string): Promise<string[]> {
    return this.storage.listKeys(prefix, 'private');
  }
}
