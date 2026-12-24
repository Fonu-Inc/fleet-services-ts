import type { KycProviderFailure, KycProviderName } from './provider';

/** 'review': passed at the provider, but the face match or the ID could not be confirmed; an admin decides. */
export const LIVENESS_STATUSES = ['pending', 'passed', 'review', 'failed', 'abandoned'] as const;
export type LivenessStatus = (typeof LIVENESS_STATUSES)[number];

/** Who takes the check: an owner operator's application, a device partner's contact person, or an installer. */
export type LivenessSubject = { type: 'application' | 'partner' | 'installer'; id: string };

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

/** What the provider says about the face and the registry photo; 'unknown' when it does not say. */
export type FaceMatch = 'matched' | 'not_matched' | 'unknown';

/** The ID the provider checked, its type in our own names (nin, drivers_licence, ...); null type when it is none of ours. */
export type CheckedId = { type: string | null; number: string | null };

export type LivenessResult = {
  reference: string;
  status: LivenessStatus;
  livenessScore: number | null;
  matchScore: number | null;
  reason: string | null;
  face: FaceMatch;
  /** Null when the provider does not report one. */
  checkedId: CheckedId | null;
};

export type LivenessWebhook =
  | { kind: 'invalid' }
  | { kind: 'ignored' }
  | { kind: 'result'; result: LivenessResult };

export interface LivenessProvider {
  readonly name: KycProviderName;
  /** False without every key the widget and its result need. */
  readonly configured: boolean;
  /** Opening a session calls the provider, so its outcome says whether the provider is up. */
  readonly callsToOpen?: boolean;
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
  /** Writes a result only over a session still pending; false when another result or an ID change got there first. */
  settle(session: StoredLivenessSession): Promise<boolean>;
  save(session: StoredLivenessSession): Promise<void>;
  findByReference(reference: string): Promise<StoredLivenessSession | null>;
  /** Newest first. */
  listForSubject(subject: LivenessSubject): Promise<StoredLivenessSession[]>;
  /** Newest first per subject. */
  listForSubjects(type: LivenessSubject['type'], ids: string[]): Promise<StoredLivenessSession[]>;
}

export const LIVENESS_SESSION_REPOSITORY = Symbol('LIVENESS_SESSION_REPOSITORY');

/** A pass from any session stands, whichever provider ran it; then one waiting for an admin; then the newest. */
export function livenessStanding(sessions: StoredLivenessSession[]): StoredLivenessSession | null {
  return sessions.find((session) => session.status === 'passed') ?? sessions.find(livenessDone) ?? sessions[0] ?? null;
}

/** Nothing is left for the person to do: passed, or waiting for an admin once submitted. */
export function livenessDone(session: StoredLivenessSession | null): session is StoredLivenessSession {
  return session?.status === 'passed' || session?.status === 'review';
}

/** The result as the applicant's app and the admin review show it. */
export function livenessView(session: StoredLivenessSession | null) {
  return {
    status: session?.status ?? ('none' as const),
    provider: session?.provider ?? null,
    reason: session?.reason ?? null,
    livenessScore: session?.livenessScore ?? null,
    matchScore: session?.matchScore ?? null,
    updatedAt: session?.updatedAt.toISOString() ?? null,
  };
}

export class LivenessUnavailableError extends Error {
  constructor() {
    super('No liveness provider is available');
    this.name = 'LivenessUnavailableError';
  }
}
