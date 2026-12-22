import { randomUUID } from 'node:crypto';
import {
  LivenessUnavailableError,
  livenessStanding,
  type LivenessIdentity,
  type LivenessLaunch,
  type LivenessProvider,
  type LivenessResult,
  type LivenessSessionRepository,
  type LivenessSubject,
  type StoredLivenessSession,
} from '../domain/liveness';
import { isFailoverReason } from '../domain/provider';
import type { KycCircuitBreaker } from './circuit-breaker';

/** The subject's ID as saved now. */
export type LivenessIdentityLookup = (id: string) => Promise<LivenessIdentity>;

const NO_FACE_MATCH = 'The provider did not confirm a face match with the ID registry photo.';
const OTHER_ID = 'The check was taken with a different ID number from the one on this KYC.';
const isNin = (value: string | null | undefined): value is string => /^\d{11}$/.test(value ?? '');

export type LivenessOpened = { session: StoredLivenessSession; launch: LivenessLaunch | null };

/**
 * The provider that leads KYC_PROVIDER_ORDER when a check starts serves its widget. Every start
 * asks again, so a switch or an outage moves the next attempt to the new lead, while a result
 * from an earlier provider is still taken by its reference.
 */
export class LivenessSessions {
  private readonly identities = new Map<LivenessSubject['type'], LivenessIdentityLookup>();

  constructor(
    /** Configured providers in KYC_PROVIDER_ORDER. */
    private readonly providers: readonly LivenessProvider[],
    private readonly sessions: LivenessSessionRepository,
    private readonly breaker: KycCircuitBreaker,
  ) {}

  /**
   * Holds a subject type's passes to its KYC: the provider must confirm the face match, and a NIN it
   * reports must be the saved one. The widget runs in the browser, so the ID it was handed can be changed there.
   */
  matchTo(type: LivenessSubject['type'], identity: LivenessIdentityLookup): void {
    this.identities.set(type, identity);
  }

  get available(): boolean {
    return this.lead() !== null;
  }

  lead(): LivenessProvider | null {
    return this.providers.find((provider) => this.breaker.state(provider.name) !== 'open') ?? null;
  }

  async open(subject: LivenessSubject, identity: LivenessIdentity): Promise<LivenessOpened> {
    const all = await this.sessions.listForSubject(subject);
    const passed = all.find((session) => session.status === 'passed');
    if (passed) return { session: passed, launch: null };
    const latest = all[0];

    for (const provider of this.providers) {
      if (!this.breaker.allow(provider.name)) continue;
      const reuse = latest?.status === 'pending' && latest.provider === provider.name ? latest : null;
      const reference = reuse?.reference ?? `fpl_${randomUUID().replace(/-/g, '')}`;
      const opened = await provider.openSession(reference, identity);
      if (opened.kind === 'failed') {
        // As in the registry checks: a refused request is not an outage.
        if (isFailoverReason(opened.reason)) this.breaker.failure(provider.name);
        else this.breaker.release(provider.name);
        continue;
      }
      // No call was made: that is no news about an outage, so it must not close the breaker.
      if (provider.callsToOpen === false) this.breaker.release(provider.name);
      else this.breaker.success(provider.name);
      if (reuse) return { session: reuse, launch: opened.launch };
      const now = new Date();
      const session: StoredLivenessSession = {
        id: randomUUID(),
        subjectType: subject.type,
        subjectId: subject.id,
        provider: provider.name,
        reference,
        status: 'pending',
        livenessScore: null,
        matchScore: null,
        reason: null,
        createdAt: now,
        updatedAt: now,
      };
      await this.sessions.save(session);
      return { session, launch: opened.launch };
    }
    throw new LivenessUnavailableError();
  }

  /** KYC switched off: the subject is let through without a widget. */
  async passUnchecked(subject: LivenessSubject): Promise<StoredLivenessSession> {
    const standing = livenessStanding(await this.sessions.listForSubject(subject));
    if (standing?.status === 'passed') return standing;
    const now = new Date();
    const session: StoredLivenessSession = {
      id: randomUUID(),
      subjectType: subject.type,
      subjectId: subject.id,
      provider: null,
      reference: `fpl_${randomUUID().replace(/-/g, '')}`,
      status: 'passed',
      livenessScore: null,
      matchScore: null,
      reason: 'KYC is switched off: passed without a liveness check.',
      createdAt: now,
      updatedAt: now,
    };
    await this.sessions.save(session);
    return session;
  }

  /**
   * A pass and any check still open stop counting, as when the subject's ID changed and they were about the old one.
   * Failures stay as they are, for the admin review.
   */
  async restart(subject: LivenessSubject, reason = 'The ID details changed after this check started.'): Promise<void> {
    for (const session of await this.sessions.listForSubject(subject)) {
      if (session.status !== 'passed' && session.status !== 'pending') continue;
      await this.sessions.save({
        ...session,
        status: 'abandoned',
        reason,
        updatedAt: new Date(),
      });
    }
  }

  /**
   * The standing result. Without a pass, every open session whose provider can be asked is asked first,
   * the earlier provider's too: its result still counts after a switch.
   */
  async status(subject: LivenessSubject): Promise<StoredLivenessSession | null> {
    const all = await this.sessions.listForSubject(subject);
    const standing = livenessStanding(all);
    if (standing?.status === 'passed') return standing;
    let changed = false;
    for (const session of all.filter((candidate) => candidate.status === 'pending')) {
      const provider = this.providers.find((candidate) => candidate.name === session.provider);
      const fetched = provider ? await provider.fetchResult(session.reference) : null;
      if (!fetched || fetched.status === 'pending') continue;
      await this.apply(session, fetched);
      changed = true;
    }
    return changed ? livenessStanding(await this.sessions.listForSubject(subject)) : standing;
  }

  async standings(type: LivenessSubject['type'], ids: string[]): Promise<Map<string, StoredLivenessSession>> {
    const bySubject = new Map<string, StoredLivenessSession[]>();
    for (const session of await this.sessions.listForSubjects(type, ids)) {
      bySubject.set(session.subjectId, [...(bySubject.get(session.subjectId) ?? []), session]);
    }
    const standings = new Map<string, StoredLivenessSession>();
    for (const [id, sessions] of bySubject) {
      const standing = livenessStanding(sessions);
      if (standing) standings.set(id, standing);
    }
    return standings;
  }

  /** 'invalid' on a bad signature or an unknown provider; a reference nobody holds is ignored. */
  async receiveWebhook(
    providerName: string,
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<'invalid' | 'ignored' | 'applied'> {
    const provider = this.providers.find((candidate) => candidate.name === providerName);
    if (!provider) return 'invalid';
    const parsed = provider.parseWebhook(rawBody, headers);
    if (parsed.kind !== 'result') return parsed.kind;
    const session = await this.sessions.findByReference(parsed.result.reference);
    if (!session || session.provider !== provider.name) return 'ignored';
    await this.apply(session, parsed.result);
    return 'applied';
  }

  private async apply(session: StoredLivenessSession, reported: LivenessResult): Promise<void> {
    // A finished verdict is final; a late or repeated delivery never moves it.
    if (session.status !== 'pending' || reported.status === 'pending') return;
    const result = await this.heldToKyc(session, reported);
    await this.sessions.settle({
      ...session,
      status: result.status,
      livenessScore: result.livenessScore,
      matchScore: result.matchScore,
      reason: result.reason,
      updatedAt: new Date(),
    });
  }

  private async heldToKyc(session: StoredLivenessSession, result: LivenessResult): Promise<LivenessResult> {
    const lookup = this.identities.get(session.subjectType);
    if (!lookup || result.status !== 'passed') return result;
    if (!result.faceMatched) return { ...result, status: 'failed', reason: NO_FACE_MATCH };
    const saved = await lookup(session.subjectId);
    const differs = saved.identificationType === 'nin' && isNin(result.nin) && result.nin !== saved.identificationNumber;
    return differs ? { ...result, status: 'failed', reason: OTHER_ID } : result;
  }
}
