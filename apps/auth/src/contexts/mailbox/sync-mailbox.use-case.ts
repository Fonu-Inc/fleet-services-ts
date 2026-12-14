import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { errorMessage, orFallback } from '@shared/errors';
import { EVENT_BUS, type EventBus } from '@shared/eventbus';
import { SecretCipherService } from '@shared/crypto';
import {
  MAIL_CREDENTIALS_REPOSITORY,
  type MailCredentialsRepository,
} from '../../mail-credentials.repository';
import {
  readBounceReport,
  resolveThreadId,
  summariseThread,
  type MailMessage,
} from './mailbox.domain';
import { MAILBOX_READER, type MailboxReader } from './mailbox-reader.port';
import { MAILBOX_REPOSITORY, type MailboxRepository } from './mailbox.repository';

const DEFAULT_FOLDER = 'INBOX';
const MESSAGES_PER_SYNC = 100;

export type SyncResult = {
  tenantId: string;
  folder: string;
  fetched: number;
  threadsTouched: number;
  lastUid: number;
};

export type MailboxSyncSummary = {
  tenantId: string;
  folders: SyncResult[];
  failed: Array<{ folder: string; reason: string }>;
};

/** Pulls new mail for one tenant and files it into threads; holds no protocol knowledge. */
@Injectable()
export class SyncMailboxUseCase {
  private readonly logger = new Logger(SyncMailboxUseCase.name);

  constructor(
    @Inject(MAIL_CREDENTIALS_REPOSITORY)
    private readonly credentials: MailCredentialsRepository,
    @Inject(MAILBOX_READER) private readonly reader: MailboxReader,
    @Inject(MAILBOX_REPOSITORY) private readonly repository: MailboxRepository,
    @Inject(SecretCipherService) private readonly cipher: SecretCipherService,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
  ) {}

  /**
   * Syncs inbox, Sent and Trash, each on its own cursor: a reply sent from the
   * tenant's own mail client exists only in Sent. A failing folder does not stop the rest.
   */
  async syncAllFolders(tenantId: string): Promise<MailboxSyncSummary> {
    const stored = await this.credentials.findByTenant(tenantId);
    if (!stored) return { tenantId, folders: [], failed: [] };

    const folders = await this.reader.discoverFolders({
      host: stored.imap.host,
      port: stored.imap.port,
      username: stored.imap.username,
      password: this.cipher.decrypt(stored.imap.passwordCiphertext),
      secure: stored.imap.secure,
    });

    const wanted = [folders.inbox, folders.sent, folders.trash].filter(
      (folder): folder is string => Boolean(folder),
    );

    const results: SyncResult[] = [];
    const failed: Array<{ folder: string; reason: string }> = [];

    for (const folder of wanted) {
      try {
        results.push(await this.execute(tenantId, folder));
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'sync failed';
        this.logger.warn(`mailbox_folder_sync_failed:${tenantId}:${folder}:${reason}`);
        failed.push({ folder, reason });
      }
    }

    return { tenantId, folders: results, failed };
  }

  async execute(tenantId: string, folder = DEFAULT_FOLDER): Promise<SyncResult> {
    const stored = await this.credentials.findByTenant(tenantId);
    if (!stored) {
      return { tenantId, folder, fetched: 0, threadsTouched: 0, lastUid: 0 };
    }

    const state = await this.repository.getSyncState(tenantId, folder);
    const sinceUid = state?.lastUid ?? 0;

    let fetched;
    try {
      fetched = await this.reader.fetchMessages({
        connection: {
          host: stored.imap.host,
          port: stored.imap.port,
          username: stored.imap.username,
          password: this.cipher.decrypt(stored.imap.passwordCiphertext),
          secure: stored.imap.secure,
        },
        folder,
        sinceUid,
        limit: MESSAGES_PER_SYNC,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'mailbox sync failed';
      // Recorded against the credential so the tenant sees why their mailbox stopped updating.
      await this.credentials.recordVerification(tenantId, null, message);
      await this.repository.saveSyncState({
        tenantId,
        folder,
        lastUid: sinceUid,
        lastSyncedAt: state?.lastSyncedAt ?? null,
        lastError: message,
      });
      throw error;
    }

    if (fetched.length === 0) {
      await this.markSynced(tenantId, folder, sinceUid);
      return { tenantId, folder, fetched: 0, threadsTouched: 0, lastUid: sinceUid };
    }

    const messages = await this.assignThreads(tenantId, fetched);
    await this.repository.saveMessages(messages);

    await this.recordBounces(tenantId, messages);

    const threadIds = [...new Set(messages.map((message) => message.threadId))];
    await this.rebuildThreads(tenantId, threadIds);

    const lastUid = Math.max(sinceUid, ...fetched.map((message) => message.uid));
    await this.markSynced(tenantId, folder, lastUid);
    await this.announce(tenantId, folder, messages.length, threadIds);

    return {
      tenantId,
      folder,
      fetched: messages.length,
      threadsTouched: threadIds.length,
      lastUid,
    };
  }

  /** Resolved against stored mail and this batch, so a reply in the same batch joins its parent's thread. */
  private async assignThreads(
    tenantId: string,
    fetched: Awaited<ReturnType<MailboxReader['fetchMessages']>>,
  ): Promise<MailMessage[]> {
    const lookupIds = [
      ...new Set(
        fetched.flatMap((message) => [
          ...message.references,
          ...(message.inReplyTo ? [message.inReplyTo] : []),
        ]),
      ),
    ];
    const known = await this.repository.findThreadIdsByMessageIds(tenantId, lookupIds);

    // Oldest first, so a parent is filed before the reply that refers to it.
    const ordered = [...fetched].sort((left, right) => left.sentAt.localeCompare(right.sentAt));

    return ordered.map((message) => {
      const threadId = resolveThreadId(message, known);
      known.set(message.messageId, threadId);
      return { ...message, id: randomUUID(), tenantId, threadId };
    });
  }

  /**
   * Counts and thread ids only, never content. Best-effort: the mail is already
   * stored and the client finds it on its next refetch.
   */
  private async announce(
    tenantId: string,
    folder: string,
    newMessages: number,
    threadIds: readonly string[],
  ): Promise<void> {
    await orFallback(
      () =>
        this.bus.publish(`tm.${tenantId}.mailbox.updated`, {
          id: randomUUID(),
          type: 'mailbox.updated',
          version: 1,
          occurred_at: new Date().toISOString(),
          tenant_id: tenantId,
          data: { folder, newMessages, threadIds: [...threadIds] },
        }),
      undefined,
      (error) => this.logger.warn(`mailbox_announce_failed:${tenantId}:${errorMessage(error)}`),
    );
  }

  /** A bounce email is the only delivery signal there is: SMTP acceptance only means the relay took it. */
  private async recordBounces(tenantId: string, messages: readonly MailMessage[]): Promise<void> {
    for (const message of messages) {
      const report = readBounceReport(message);
      if (!report) continue;

      const original = await this.repository.findByMessageId(tenantId, report.originalMessageId);
      if (!original) {
        this.logger.warn(`bounce_for_unknown_message:${tenantId}:${report.originalMessageId}`);
        continue;
      }

      await this.repository.recordDelivery(tenantId, original.messageId, 'bounced', report.reason);
      this.logger.log(`mail_bounced:${tenantId}:${original.messageId}`);
    }
  }

  /** Recomputed from every message in the thread, not just the new ones. */
  private async rebuildThreads(tenantId: string, threadIds: readonly string[]): Promise<void> {
    const all = await this.repository.messagesForThreads(tenantId, threadIds);
    const byThread = new Map<string, MailMessage[]>();
    for (const message of all) {
      const bucket = byThread.get(message.threadId) ?? [];
      bucket.push(message);
      byThread.set(message.threadId, bucket);
    }

    await this.repository.saveThreads(
      [...byThread.entries()].map(([threadId, messages]) =>
        summariseThread(threadId, tenantId, messages),
      ),
    );
  }

  private async markSynced(tenantId: string, folder: string, lastUid: number): Promise<void> {
    const now = new Date();
    await this.repository.saveSyncState({
      tenantId,
      folder,
      lastUid,
      lastSyncedAt: now.toISOString(),
      lastError: null,
    });
    await this.credentials.recordVerification(tenantId, now, null);
  }
}
