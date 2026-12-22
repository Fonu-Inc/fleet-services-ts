import type { AppConfigService } from '@shared/config';
import type { LivenessIdentity, LivenessProvider, LivenessResult, LivenessWebhook } from '../../domain/liveness';
import { KycProviderName } from '../../domain/provider';
import { requestJson } from '../kyb/kyb-http';
import { header, parseJson, read, result, score, signatureValid, text } from './liveness-http';

/** Dojah's EasyOnboard widget; the result comes by signed webhook or by reference lookup. */
export class DojahLivenessAdapter implements LivenessProvider {
  readonly name = KycProviderName.Dojah;
  readonly callsToOpen = false;

  constructor(private readonly config: AppConfigService) {}

  get configured(): boolean {
    const { appId, secretKey } = this.config.kyb.dojah;
    const { publicKey, widgetId } = this.config.liveness.dojah;
    return [appId, secretKey, publicKey, widgetId].every((value) => value.length > 0);
  }

  async openSession(reference: string, identity: LivenessIdentity) {
    return {
      kind: 'ok' as const,
      launch: {
        provider: KycProviderName.Dojah as const,
        appId: this.config.kyb.dojah.appId,
        publicKey: this.config.liveness.dojah.publicKey,
        widgetId: this.config.liveness.dojah.widgetId,
        referenceId: reference,
        idType: identity.identificationType,
        idNumber: identity.identificationNumber,
      },
    };
  }

  async fetchResult(reference: string): Promise<LivenessResult | null> {
    const { baseUrl, appId, secretKey } = this.config.kyb.dojah;
    const outcome = await requestJson(
      `${baseUrl}/api/v1/kyc/verification?reference_id=${encodeURIComponent(reference)}`,
      { method: 'GET', headers: { AppId: appId, Authorization: secretKey } },
      this.config.kyc.providerTimeoutMs,
    );
    if (outcome.kind === 'failed') return null;
    return dojahResult(reference, read(outcome.body, 'entity') ?? outcome.body);
  }

  parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): LivenessWebhook {
    const secret = this.config.liveness.dojah.webhookSecret;
    if (!signatureValid('sha256', secret, rawBody, header(headers, 'x-dojah-signature'))) return { kind: 'invalid' };
    const body = parseJson(rawBody);
    const reference = text(body, 'reference_id') ?? text(body, 'metadata', 'reference_id') ?? text(body, 'data', 'reference_id');
    if (!reference) return { kind: 'ignored' };
    return { kind: 'result', result: dojahResult(reference, body) };
  }
}

export function dojahResult(reference: string, body: unknown): LivenessResult {
  const selfie = read(body, 'data', 'selfie') ?? read(body, 'selfie');
  const livenessScore = score(selfie, 'liveness_score') ?? score(selfie, 'data', 'liveness_score');
  const matchScore = score(selfie, 'match_score') ?? score(selfie, 'data', 'match_score');
  const verification = (text(body, 'verification_status') ?? '').toLowerCase();
  const selfieMessage = text(selfie, 'message');

  if (verification === 'abandoned') return result(reference, 'abandoned', livenessScore, matchScore, 'The check was left before it finished.');
  // "Completed" only means the flow ended; status says whether it went well.
  const selfieFailed = read(selfie, 'status') === false;
  if (verification === 'failed' || selfieFailed || (verification === 'completed' && read(body, 'status') === false)) {
    const message = selfieFailed ? selfieMessage : text(body, 'message') ?? selfieMessage;
    return result(reference, 'failed', livenessScore, matchScore, message ?? 'The liveness check did not pass.');
  }
  if (verification === 'completed') {
    const nin = (text(body, 'id_type') ?? '').toUpperCase() === 'NIN' ? text(body, 'value') : null;
    return {
      ...result(reference, 'passed', livenessScore, matchScore, null),
      faceMatched: matchScore !== null,
      nin: nin ?? text(body, 'data', 'government_data', 'data', 'nin', 'entity', 'nin'),
    };
  }
  return result(reference, 'pending', livenessScore, matchScore, null);
}
