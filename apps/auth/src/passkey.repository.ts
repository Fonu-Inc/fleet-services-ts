import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from './contexts/auth/session/infrastructure/persistence/auth-orm';

export type StoredPasskey = {
  id: string;
  userId: string;
  credentialId: string;
  publicKey: string;
  signCount: number;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
};

/** An `add` key is a challenge; a `password` key is the hash of the token a password sign-in returned. */
export type PasskeyTicket = { key: string; purpose: 'add' | 'password'; userId: string; expiresAt: Date };

export interface PasskeyRepository {
  /** Newest first. */
  listFor(userId: string): Promise<StoredPasskey[]>;
  findByCredentialId(credentialId: string): Promise<StoredPasskey | null>;
  /** False when that passkey is already saved. */
  add(passkey: StoredPasskey): Promise<boolean>;
  /** Null when it is not this user's. */
  remove(userId: string, id: string): Promise<StoredPasskey | null>;
  /** False when the count did not move on, which a copied passkey gives away. Synced passkeys always send 0. */
  markUsed(id: string, signCount: number, now: Date): Promise<boolean>;
  saveTicket(ticket: PasskeyTicket): Promise<void>;
  hasTicket(key: string, purpose: PasskeyTicket['purpose'], userId: string): Promise<boolean>;
  /** Spends the ticket: of two uses, only the first gets it. Null when unknown, spent or expired. */
  takeTicket(key: string, purpose: PasskeyTicket['purpose']): Promise<{ userId: string } | null>;
}

export const PASSKEY_REPOSITORY = Symbol('PASSKEY_REPOSITORY');

@Injectable()
export class InMemoryPasskeyRepository implements PasskeyRepository {
  private readonly passkeys = new Map<string, StoredPasskey>();
  private readonly tickets = new Map<string, PasskeyTicket>();

  async listFor(userId: string) {
    return [...this.passkeys.values()].filter((p) => p.userId === userId).reverse();
  }

  async findByCredentialId(credentialId: string) {
    return [...this.passkeys.values()].find((p) => p.credentialId === credentialId) ?? null;
  }

  async add(passkey: StoredPasskey) {
    if (await this.findByCredentialId(passkey.credentialId)) return false;
    this.passkeys.set(passkey.id, { ...passkey });
    return true;
  }

  async remove(userId: string, id: string) {
    const found = this.passkeys.get(id);
    if (found?.userId !== userId) return null;
    this.passkeys.delete(id);
    return found;
  }

  async markUsed(id: string, signCount: number, now: Date) {
    const found = this.passkeys.get(id);
    if (!found || !(signCount > found.signCount || (signCount === 0 && found.signCount === 0))) return false;
    Object.assign(found, { signCount, lastUsedAt: now });
    return true;
  }

  async saveTicket(ticket: PasskeyTicket) {
    this.tickets.set(ticket.key, ticket);
  }

  async hasTicket(key: string, purpose: PasskeyTicket['purpose'], userId: string) {
    const ticket = this.tickets.get(key);
    return ticket?.purpose === purpose && ticket.userId === userId && ticket.expiresAt > new Date();
  }

  async takeTicket(key: string, purpose: PasskeyTicket['purpose']) {
    const ticket = this.tickets.get(key);
    if (ticket?.purpose !== purpose) return null;
    this.tickets.delete(key);
    return ticket.expiresAt > new Date() ? { userId: ticket.userId } : null;
  }
}

type PasskeyRow = {
  id: string; user_id: string; credential_id: string; public_key: string; sign_count: string | number;
  name: string; created_at: string | Date; last_used_at: string | Date | null;
};

@Injectable()
export class MikroPasskeyRepository implements PasskeyRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async listFor(userId: string) {
    const rows = await this.sql<PasskeyRow>(`select * from auth_passkeys where user_id = ? order by created_at desc, id`, [userId]);
    return rows.map(toPasskey);
  }

  async findByCredentialId(credentialId: string) {
    const [row] = await this.sql<PasskeyRow>(`select * from auth_passkeys where credential_id = ?`, [credentialId]);
    return row ? toPasskey(row) : null;
  }

  async add(p: StoredPasskey) {
    const rows = await this.sql(
      `insert into auth_passkeys (id, user_id, credential_id, public_key, sign_count, name, created_at)
       values (?, ?, ?, ?, ?, ?, ?) on conflict (credential_id) do nothing returning id`,
      [p.id, p.userId, p.credentialId, p.publicKey, p.signCount, p.name, p.createdAt],
    );
    return rows.length > 0;
  }

  async remove(userId: string, id: string) {
    const [row] = await this.sql<PasskeyRow>(`delete from auth_passkeys where id = ? and user_id = ? returning *`, [id, userId]);
    return row ? toPasskey(row) : null;
  }

  async markUsed(id: string, signCount: number, now: Date) {
    const rows = await this.sql(
      `update auth_passkeys set sign_count = ?, last_used_at = ?
       where id = ? and (sign_count < ? or (sign_count = 0 and ? = 0)) returning id`,
      [signCount, now, id, signCount, signCount],
    );
    return rows.length > 0;
  }

  async saveTicket(ticket: PasskeyTicket) {
    await this.sql(`delete from auth_passkey_tickets where expires_at < now()`, []);
    await this.sql(
      `insert into auth_passkey_tickets (key, purpose, user_id, expires_at) values (?, ?, ?, ?)
       on conflict (key) do nothing`,
      [ticket.key, ticket.purpose, ticket.userId, ticket.expiresAt],
    );
  }

  async hasTicket(key: string, purpose: PasskeyTicket['purpose'], userId: string) {
    const rows = await this.sql(
      `select 1 from auth_passkey_tickets where key = ? and purpose = ? and user_id = ? and expires_at > now()`, [key, purpose, userId]);
    return rows.length > 0;
  }

  async takeTicket(key: string, purpose: PasskeyTicket['purpose']) {
    const [row] = await this.sql<{ user_id: string; live: boolean }>(
      `delete from auth_passkey_tickets where key = ? and purpose = ? returning user_id, expires_at > now() as live`, [key, purpose]);
    return row?.live ? { userId: row.user_id } : null;
  }

  private async sql<T = unknown>(query: string, params: unknown[]): Promise<T[]> {
    const orm = await getAuthOrm(this.config.db);
    return orm.em.fork().getConnection().execute<T[]>(query, params);
  }
}

function toPasskey(row: PasskeyRow): StoredPasskey {
  return {
    id: row.id,
    userId: row.user_id,
    credentialId: row.credential_id,
    publicKey: row.public_key,
    signCount: Number(row.sign_count),
    name: row.name,
    createdAt: new Date(row.created_at),
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at) : null,
  };
}
