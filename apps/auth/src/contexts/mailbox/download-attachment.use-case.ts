import { Inject, Injectable, Logger } from '@nestjs/common';
import { SecretCipherService } from '@shared/crypto';
import { ObjectStorageService } from '@shared/object-storage';
import {
  MAIL_CREDENTIALS_REPOSITORY,
  type MailCredentialsRepository,
} from '../../mail-credentials.repository';
import { TOKEN_SERVICE, USER_REPOSITORY } from '../auth/session';
import { resolveActorUser } from '../auth/session/application/use-cases/support/resolve-actor-user';
import type { TokenService } from '../auth/session/domain/ports/token-service.port';
import type { UserRepository } from '../auth/session/domain/ports/user-repository.port';
import { MAILBOX_READER, type MailboxReader } from './mailbox-reader.port';
import { MAILBOX_REPOSITORY, type MailboxRepository } from './mailbox.repository';
import { StorageQuotaService } from '../../storage-quota.service';

export class AttachmentNotFoundError extends Error {
  constructor() {
    super('No such attachment');
  }
}

const DOWNLOAD_URL_TTL_SECONDS = 300;

/** Fetched from the mail server on first request, then served from object storage. */
@Injectable()
export class DownloadAttachmentUseCase {
  private readonly logger = new Logger(DownloadAttachmentUseCase.name);

  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(MAIL_CREDENTIALS_REPOSITORY)
    private readonly credentials: MailCredentialsRepository,
    @Inject(MAILBOX_REPOSITORY) private readonly repository: MailboxRepository,
    @Inject(MAILBOX_READER) private readonly reader: MailboxReader,
    @Inject(ObjectStorageService) private readonly storage: ObjectStorageService,
    @Inject(SecretCipherService) private readonly cipher: SecretCipherService,
    @Inject(StorageQuotaService) private readonly storageQuota: StorageQuotaService,
  ) {}

  async execute(accessToken: string, messageId: string, index: number) {
    const actor = await resolveActorUser(accessToken, this.tokenService, this.userRepository);

    // Tenant-scoped read: a caller cannot name another organisation's message.
    const message = await this.repository.findByMessageId(actor.tenantId, messageId);
    const attachment = message?.attachments[index];
    if (!message || !attachment) throw new AttachmentNotFoundError();

    if (attachment.storageKey) {
      return this.linkTo(attachment.storageKey, attachment.filename);
    }

    const stored = await this.credentials.findByTenant(actor.tenantId);
    if (!stored) throw new AttachmentNotFoundError();

    const bytes = await this.reader.fetchAttachment({
      connection: {
        host: stored.imap.host,
        port: stored.imap.port,
        username: stored.imap.username,
        password: this.cipher.decrypt(stored.imap.passwordCiphertext),
        secure: stored.imap.secure,
      },
      folder: message.folder,
      uid: message.uid,
      index,
    });
    if (!bytes) throw new AttachmentNotFoundError();

    const key = `mailbox/${actor.tenantId}/${encodeURIComponent(messageId)}/${index}-${bytes.filename}`;
    await this.storage.putObject({
      key,
      body: bytes.content,
      contentType: bytes.contentType,
      visibility: 'private',
    });

    // Counted once, when the bytes first land in storage.
    await this.storageQuota.record(actor.tenantId, 'mailbox', bytes.content.byteLength);

    await this.repository.saveMessages([
      {
        ...message,
        attachments: message.attachments.map((existing, position) =>
          position === index ? { ...existing, storageKey: key } : existing,
        ),
      },
    ]);

    return this.linkTo(key, bytes.filename);
  }

  /** Presigned and short-lived: the object itself stays private. */
  private async linkTo(key: string, filename: string) {
    return {
      filename,
      url: await this.storage.createPresignedDownloadUrl({
        key,
        expiresIn: DOWNLOAD_URL_TTL_SECONDS,
      }),
      expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
    };
  }
}
