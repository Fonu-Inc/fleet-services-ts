import { Injectable, Logger } from '@nestjs/common';
import { ImapFlow } from 'imapflow';
import { isPubliclyRoutableHost } from '@shared/http';
import { UnsafeMailboxHostError } from './imap-mailbox.reader';
import type { MailboxWatcher, StopWatching, WatchRequest } from './mailbox-watcher.port';

/** IMAP IDLE: the server announces new mail instead of being polled. */
@Injectable()
export class ImapMailboxWatcher implements MailboxWatcher {
  private readonly logger = new Logger(ImapMailboxWatcher.name);

  async watch(request: WatchRequest): Promise<StopWatching> {
    if (!isPubliclyRoutableHost(request.connection.host)) {
      throw new UnsafeMailboxHostError(request.connection.host);
    }

    const client = new ImapFlow({
      host: request.connection.host,
      port: request.connection.port,
      secure: request.connection.secure,
      auth: { user: request.connection.username, pass: request.connection.password },
      logger: false,
      // Without this a half-open socket looks healthy while receiving nothing.
      socketTimeout: 10 * 60 * 1000,
    });

    let stopped = false;

    client.on('error', (error: Error) => {
      if (stopped) return;
      request.onDropped(error.message);
    });
    client.on('close', () => {
      if (stopped) return;
      request.onDropped('connection closed');
    });
    client.on('exists', () => {
      if (!stopped) request.onNewMail();
    });

    await client.connect();
    await client.mailboxOpen(request.folder);

    return async () => {
      stopped = true;
      client.removeAllListeners();
      await client.logout().catch(() => {
        // Shutting down anyway; a failed logout changes nothing.
      });
    };
  }
}
