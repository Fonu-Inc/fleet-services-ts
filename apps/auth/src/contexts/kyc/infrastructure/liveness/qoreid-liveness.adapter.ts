import type { AppConfigService } from '@shared/config';
import type { LivenessIdentity, LivenessProvider, LivenessResult, LivenessWebhook } from '../../domain/liveness';
import { KycProviderName } from '../../domain/provider';
import { requestJson } from '../kyb/kyb-http';
import { header, parseJson, read, result, score, signatureValid, text } from './liveness-http';

const PASSED = new Set(['verified', 'passed', 'success', 'successful', 'completed']);
const FAILED = new Set(['failed', 'unverified', 'id_mismatch', 'rejected', 'not_verified']);

/** QoreID's web SDK with a single-use session token; the result comes only by signed webhook. */
export class QoreIdLivenessAdapter implements LivenessProvider {
  readonly name = KycProviderName.QoreId;

  constructor(private readonly config: AppConfigService) {}

  get configured(): boolean {
    const { clientId, secret } = this.config.kyb.qoreid;
    return [clientId, secret, this.config.liveness.qoreid.webhookSecret].every((value) => value.length > 0);
  }

  async openSession(reference: string, identity: LivenessIdentity) {
    const { baseUrl, clientId, secret } = this.config.kyb.qoreid;
    const productCode = this.config.liveness.qoreid.productCode;
    const outcome = await requestJson(
      `${baseUrl}/v1/sessions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ productCode, reference }),
      },
      this.config.kyc.providerTimeoutMs,
    );
    if (outcome.kind === 'failed') return outcome;
    const token = text(outcome.body, 'sdkSessionToken') ?? text(outcome.body, 'data', 'sdkSessionToken');
    if (!token) return { kind: 'failed' as const, reason: 'http_5xx' as const };
    return {
      kind: 'ok' as const,
      launch: {
        provider: KycProviderName.QoreId as const,
        token,
        customerReference: reference,
        productCode,
        expiresAt: text(outcome.body, 'expiresAt') ?? text(outcome.body, 'data', 'expiresAt'),
        idType: identity.identificationType,
        idNumber: identity.identificationNumber,
      },
    };
  }

  async fetchResult(): Promise<LivenessResult | null> {
    return null;
  }

  parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): LivenessWebhook {
    const secret = this.config.liveness.qoreid.webhookSecret;
    if (!signatureValid('sha512', secret, rawBody, header(headers, 'x-verifyme-signature'))) return { kind: 'invalid' };
    const body = parseJson(rawBody);
    const data = read(body, 'data') ?? body;
    const reference = text(data, 'customerReference') ?? text(data, 'reference') ?? text(body, 'customerReference') ?? text(body, 'reference');
    if (!reference) return { kind: 'ignored' };
    return { kind: 'result', result: qoreIdResult(reference, data) };
  }
}

export function qoreIdResult(reference: string, data: unknown): LivenessResult {
  const face = read(data, 'summary', 'face_verification_check');
  const matchScore = score(face, 'match_score');
  const livenessScore = score(data, 'summary', 'liveness_check', 'score') ?? score(data, 'liveness', 'score');
  const status = (text(data, 'status', 'status') ?? text(data, 'status') ?? '').toLowerCase();
  const faceMatched = read(face, 'match');

  if (FAILED.has(status) || faceMatched === false) {
    return result(reference, 'failed', livenessScore, matchScore, text(face, 'message') ?? 'The liveness check did not pass.');
  }
  if (PASSED.has(status)) {
    const nin = text(data, 'nin', 'nin');
    return result(reference, 'passed', livenessScore, matchScore, null, {
      // QoreID says match true or false; it documents no scale for the score, so a score alone says nothing.
      face: faceMatched === true ? 'matched' : 'unknown',
      checkedId: nin ? { type: 'nin', number: nin } : null,
    });
  }
  return result(reference, 'pending', livenessScore, matchScore, null);
}
