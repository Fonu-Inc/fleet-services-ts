import type { AuthUser } from "../entities/auth-user.entity";

export type UserSessionActivity = {
  userId: string;
  hasActiveSession: boolean;
  lastActiveAt: Date | null;
};

export interface SessionStore {
  /** Starts a session: a new family of refresh tokens. */
  save(refreshToken: string, user: AuthUser): Promise<void>;
  /** The session's user; null for a token unknown, revoked or already spent. */
  getByRefreshToken(refreshToken: string): Promise<AuthUser | null>;
  /** Spends oldToken (kept, so reuse is recognised) and continues under newToken; false when already spent. */
  rotate(oldToken: string, newToken: string, user: AuthUser): Promise<boolean>;
  /** When and for whom this token was rotated away; null if it never was. */
  findSpent(refreshToken: string): Promise<{ spentAt: Date; user: AuthUser } | null>;
  /** Adds newToken to the session spentToken belonged to. False once that session is gone. */
  branch(spentToken: string, newToken: string, user: AuthUser): Promise<boolean>;
  /** Ends the whole session the token belongs to, every token of it. */
  revokeFamily(refreshToken: string): Promise<void>;
  /** The previous refresh, since refresh rotates the token: how long the session has been idle. */
  lastActiveAt(refreshToken: string): Promise<Date | null>;
  /** Marks a just-opened session as the mobile app's, proven by App Check; its tokens keep the mark. */
  markMobile(refreshToken: string): Promise<void>;
  isMobile(refreshToken: string): Promise<boolean>;
  deleteByRefreshToken(refreshToken: string): Promise<void>;
  deleteAllForUser(userId: string): Promise<void>;
  listUserActivity(userIds: string[]): Promise<UserSessionActivity[]>;
}

export const SESSION_STORE = Symbol("SESSION_STORE");
