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
import type { KycCircuitBreaker } from './circuit-breaker';

export type LivenessOpened = { session: StoredLivenessSession; launch: LivenessLaunch | null };

/**
 * The provider that leads KYC_PROVIDER_ORDER when a check starts serves its widget. Every start
 * asks again, so a switch or an outage moves the next attempt to the new lead, while a result
 * from an earlier provider is still taken by its reference.
 */
export class LivenessSessions {
  constructor(
    /** Configured providers in KYC_PROVIDER_ORDER. */
    private readonly providers: readonly LivenessProvider[],
    private readonly sessions: LivenessSessionRepository,
    private readonly breaker: KycCircuitBreaker,
  ) {}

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
        this.breaker.failure(provider.name);
        continue;
      }
      this.breaker.success(provider.name);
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

  /** The standing result; a pending session whose provider can be asked is asked first. */
  async status(subject: LivenessSubject): Promise<StoredLivenessSession | null> {
    const all = await this.sessions.listForSubject(subject);
    const standing = livenessStanding(all);
    if (standing?.status !== 'pending') return standing;
    const provider = this.providers.find((candidate) => candidate.name === standing.provider);
    const fetched = provider ? await provider.fetchResult(standing.reference) : null;
    return fetched ? this.apply(standing, fetched) : standing;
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
    if (!session) return 'ignored';
    await this.apply(session, parsed.result);
    return 'applied';
  }

  private async apply(session: StoredLivenessSession, result: LivenessResult): Promise<StoredLivenessSession> {
    // A finished verdict is final; a late or repeated delivery never moves it.
    if (session.status !== 'pending' || result.status === 'pending') return session;
    const updated: StoredLivenessSession = {
      ...session,
      status: result.status,
      livenessScore: result.livenessScore,
      matchScore: result.matchScore,
      reason: result.reason,
      updatedAt: new Date(),
    };
    await this.sessions.save(updated);
    return updated;
  }
}
