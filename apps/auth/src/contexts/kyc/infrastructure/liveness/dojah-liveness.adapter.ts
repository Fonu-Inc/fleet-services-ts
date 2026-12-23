import type { AppConfigService } from '@shared/config';
import type { CheckedId, FaceMatch, LivenessIdentity, LivenessProvider, LivenessResult, LivenessWebhook } from '../../domain/liveness';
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

// Dojah scores a face match from 0 to 100: 90 and above is a match, below 50 it never is.
const MATCH_FROM = 90;
const NO_MATCH_BELOW = 50;

/** An empty score is normal in Dojah's answers, so it says nothing; neither does one between the two limits. */
function faceOf(selfie: unknown, score: number | null): FaceMatch {
  const said = read(selfie, 'match') ?? read(selfie, 'data', 'match');
  if (said === false) return 'not_matched';
  if (said === true || (score !== null && score >= MATCH_FROM)) return 'matched';
  return score !== null && score < NO_MATCH_BELOW ? 'not_matched' : 'unknown';
}

function idTypeOf(name: string | null): string | null {
  const type = (name ?? '').toUpperCase().replace(/[^A-Z]/g, '');
  if (type === 'NIN' || type === 'NINSLIP') return 'nin';
  if (type === 'DL' || type.startsWith('DRIV')) return 'drivers_licence';
  if (type === 'PVC' || type.startsWith('VOTER')) return 'voters_card';
  if (type.endsWith('PASSPORT')) return 'international_passport';
  return null;
}

/** The registry's own record first, then the ID the flow was run with, then the document that was scanned. */
function checkedIdOf(body: unknown): CheckedId | null {
  const nin = text(body, 'data', 'government_data', 'data', 'nin', 'entity', 'nin');
  if (nin) return { type: 'nin', number: nin };
  const value = text(body, 'value');
  if (value) return { type: idTypeOf(text(body, 'id_type')), number: value };
  const document = read(body, 'data', 'id', 'data', 'id_data');
  const number = text(document, 'document_number');
  return number ? { type: idTypeOf(text(document, 'document_type')), number } : null;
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
    return result(reference, 'passed', livenessScore, matchScore, null, { face: faceOf(selfie, matchScore), checkedId: checkedIdOf(body) });
  }
  return result(reference, 'pending', livenessScore, matchScore, null);
}
