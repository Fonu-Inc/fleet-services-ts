import type { AccountScope } from '@shared/access';

export type StoredInvite = {
  id: string;
  email: string;
  role: string;
  tenantId: string;
  token: string;
  invitedBy: string;
  status: 'pending' | 'accepted' | 'expired';
  expiresAt: Date;
  createdAt: Date;
  /** The name the inviter gave; the invitee cannot change it. */
  fullName?: string | null;
};

export interface InviteRepository {
  save(invite: StoredInvite): Promise<void>;
  findById(id: string): Promise<StoredInvite | null>;
  findByToken(token: string): Promise<StoredInvite | null>;
  /** The pending invite for this email into the given app, if any. */
  findByEmail(email: string, scope: AccountScope): Promise<StoredInvite | null>;
  findPendingByEmailForTenant(
    tenantId: string,
    email: string,
  ): Promise<StoredInvite | null>;
  listPendingByTenant(tenantId: string): Promise<StoredInvite[]>;
  markAccepted(token: string): Promise<void>;
  deleteById(id: string): Promise<void>;
  deleteByTenantId(tenantId: string): Promise<void>;
}

export const INVITE_REPOSITORY = Symbol('INVITE_REPOSITORY');
