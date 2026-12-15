import type { KycProviderFailure, KycProviderName } from './provider';

export const LIVENESS_STATUSES = ['pending', 'passed', 'failed', 'abandoned'] as const;
export type LivenessStatus = (typeof LIVENESS_STATUSES)[number];

export type LivenessSubject = { type: 'application'; id: string };

export type DojahLivenessLaunch = {
  provider: KycProviderName.Dojah;
  appId: string;
  publicKey: string;
  widgetId: string;
  referenceId: string;
  idType: string | null;
  idNumber: string | null;
};

export type QoreIdLivenessLaunch = {
  provider: KycProviderName.QoreId;
  token: string;
  customerReference: string;
  productCode: string;
  expiresAt: string | null;
  idType: string | null;
  idNumber: string | null;
};

/** What the browser needs to start the widget of the provider that leads now. */
export type LivenessLaunch = DojahLivenessLaunch | QoreIdLivenessLaunch;

export type LivenessIdentity = { identificationType: string | null; identificationNumber: string | null };

export type LivenessResult = {
  reference: string;
  status: LivenessStatus;
  livenessScore: number | null;
  matchScore: number | null;
  reason: string | null;
};

export type LivenessWebhook =
  | { kind: 'invalid' }
  | { kind: 'ignored' }
  | { kind: 'result'; result: LivenessResult };

export interface LivenessProvider {
  readonly name: KycProviderName;
  /** False without every key the widget and its result need. */
  readonly configured: boolean;
  openSession(
    reference: string,
    identity: LivenessIdentity,
  ): Promise<{ kind: 'ok'; launch: LivenessLaunch } | { kind: 'failed'; reason: KycProviderFailure }>;
  /** Null where the provider only reports by webhook, or has nothing yet. */
  fetchResult(reference: string): Promise<LivenessResult | null>;
  parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): LivenessWebhook;
}

export type StoredLivenessSession = {
  id: string;
  subjectType: LivenessSubject['type'];
  subjectId: string;
  /** Null when KYC was switched off and the check was passed unchecked. */
  provider: string | null;
  reference: string;
  status: LivenessStatus;
  livenessScore: number | null;
  matchScore: number | null;
  reason: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export interface LivenessSessionRepository {
  save(session: StoredLivenessSession): Promise<void>;
  findByReference(reference: string): Promise<StoredLivenessSession | null>;
  /** Newest first. */
  listForSubject(subject: LivenessSubject): Promise<StoredLivenessSession[]>;
  /** Newest first per subject. */
  listForSubjects(type: LivenessSubject['type'], ids: string[]): Promise<StoredLivenessSession[]>;
}

export const LIVENESS_SESSION_REPOSITORY = Symbol('LIVENESS_SESSION_REPOSITORY');

/** A subject has passed once any of its sessions passed, whichever provider ran it. */
export function livenessStanding(sessions: StoredLivenessSession[]): StoredLivenessSession | null {
  return sessions.find((session) => session.status === 'passed') ?? sessions[0] ?? null;
}

export class LivenessUnavailableError extends Error {
  constructor() {
    super('No liveness provider is available');
    this.name = 'LivenessUnavailableError';
  }
}
