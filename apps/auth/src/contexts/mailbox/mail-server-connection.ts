import type { SecretCipherService } from '@shared/crypto';
import type { MailServerSettings } from '../../mail-credentials.repository';
import type { MailboxConnection } from './mailbox-reader.port';

/** The one place a stored mail password is decrypted: to authenticate to the server that owns it. */
export function connectionTo(
  server: MailServerSettings & { passwordCiphertext: string },
  cipher: SecretCipherService,
): MailboxConnection {
  return {
    host: server.host,
    port: server.port,
    username: server.username,
    password: cipher.decrypt(server.passwordCiphertext),
    secure: server.secure,
  };
}
