import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import type {
  CacRegistrationQuery,
  IdentityQuery,
  KybCheckResult,
  KybVerificationCheck,
  KycCheckQuery,
  VehicleRegistrationQuery,
} from '../../domain/kyc';
import type {
  KycProvider,
  KycProviderFailure,
  KycProviderOutcome,
} from '../../domain/provider';
import {
  compareExact,
  compareName,
  describeMismatch,
  type HttpOutcome,
  readString,
  requestJson,
  unavailable,
  verdictFrom,
} from './kyb-http';

const PROVIDER = 'qoreid';

/**
 * The three identification types the platform accepts, each with its QoreID
 * path segment and the key its record sits under in the response. Adding a type
 * is one row here and one entry in ONBOARDING_IDENTIFICATION_TYPES.
 */
const IDENTITY_ENDPOINTS: Record<string, { path: string; record: string }> = {
  nin: { path: 'nin', record: 'nin' },
  drivers_licence: { path: 'driver-license', record: 'drivers_license' },
  passport: { path: 'passport', record: 'passport' },
};

/**
 * QoreID: CAC, NIN, driver's licence, international passport and the FRSC
 * licence plate record.
 *
 * QoreID publishes no TIN endpoint, so tax identification is not answered here
 * and falls to whichever adapter is configured for it.
 *
 * The response field names below come from QoreID's published documentation
 * and have not been exercised against a live account. They are read through
 * `readString` and mapped in one place per check so a correction is a one-line
 * change rather than a hunt.
 */
@Injectable()
export class QoreIdKybAdapter implements KycProvider {
  readonly name = PROVIDER;
  private readonly logger = new Logger(QoreIdKybAdapter.name);
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  get configured(): boolean {
    const { clientId, secret } = this.config.kyb.qoreid;
    return clientId.length > 0 && secret.length > 0;
  }

  supports(check: KybVerificationCheck, query: KycCheckQuery): boolean {
    if (!this.configured) return false;
    switch (check) {
      case 'cac_registration':
      case 'vehicle_registration':
        return true;
      case 'tax_identification':
        return false;
      case 'identity':
        return (query as IdentityQuery).identificationType in IDENTITY_ENDPOINTS;
    }
  }

  async verify(
    check: KybVerificationCheck,
    query: KycCheckQuery,
  ): Promise<KycProviderOutcome> {
    if (!this.supports(check, query)) return { kind: 'unsupported' };
    switch (check) {
      case 'cac_registration':
        return this.cacRegistration(query as CacRegistrationQuery);
      case 'identity':
        return this.identity(query as IdentityQuery);
      case 'vehicle_registration':
        return this.vehicleRegistration(query as VehicleRegistrationQuery);
      case 'tax_identification':
        // supports() already refused it; this keeps the switch total.
        return { kind: 'unsupported' };
    }
  }

  private async cacRegistration(
    query: CacRegistrationQuery,
  ): Promise<KycProviderOutcome> {
    const body = await this.call(
      `identities/cac-basic/${encodeURIComponent(query.rcNumber)}`,
      { regNumber: query.rcNumber },
    );
    if (body.kind === 'failed') return body;
    if (body.body === null) {
      return this.refused('cac_registration', query.rcNumber);
    }

    const companyName = readString(body.body, 'cac', 'companyName');
    if (companyName === null) {
      return {
        kind: 'answered',
        result: {
          check: 'cac_registration',
          verdict: 'not_found',
          reference: query.rcNumber,
          summary: 'No company is registered under this number.',
          fields: [],
          provider: PROVIDER,
          checkedAt: new Date(),
        },
      };
    }

    const fields = [
      compareName('Company name', query.organizationName, companyName),
      compareExact(
        'RC number',
        query.rcNumber,
        readString(body.body, 'cac', 'rcNumber'),
      ),
    ];
    return { kind: 'answered', result: this.resultOf('cac_registration', query.rcNumber, fields) };
  }

  private async identity(query: IdentityQuery): Promise<KycProviderOutcome> {
    const endpoint = IDENTITY_ENDPOINTS[query.identificationType];
    if (!endpoint) return { kind: 'unsupported' };

    const [firstname = '', ...rest] = query.contactFullName.split(' ');
    const body = await this.call(
      `identities/${endpoint.path}/${encodeURIComponent(query.identificationNumber)}`,
      { firstname, lastname: rest.join(' ') },
    );
    if (body.kind === 'failed') return body;
    if (body.body === null) {
      return this.refused('identity', query.identificationNumber);
    }

    const registryFirst = readString(body.body, endpoint.record, 'firstname');
    if (registryFirst === null) {
      return {
        kind: 'answered',
        result: {
          check: 'identity',
          verdict: 'not_found',
          reference: query.identificationNumber,
          summary: 'No record is held for this identification number.',
          fields: [],
          provider: PROVIDER,
          checkedAt: new Date(),
        },
      };
    }

    const fields = [
      compareName(
        'Name on the identification',
        query.contactFullName,
        `${registryFirst} ${readString(body.body, endpoint.record, 'lastname') ?? ''}`.trim(),
      ),
    ];
    return {
      kind: 'answered',
      result: this.resultOf('identity', query.identificationNumber, fields),
    };
  }

  private async vehicleRegistration(
    query: VehicleRegistrationQuery,
  ): Promise<KycProviderOutcome> {
    const body = await this.call(
      `identities/license-plate-basic/${encodeURIComponent(query.registrationNumber)}`,
      {},
    );
    if (body.kind === 'failed') return body;
    if (body.body === null) {
      return this.refused('vehicle_registration', query.registrationNumber);
    }

    const owner = [
      readString(body.body, 'license_plate', 'firstname'),
      readString(body.body, 'license_plate', 'lastname'),
    ]
      .filter((part): part is string => part !== null)
      .join(' ');

    if (owner.length === 0) {
      return {
        kind: 'answered',
        result: {
          check: 'vehicle_registration',
          verdict: 'not_found',
          reference: query.registrationNumber,
          summary: 'No vehicle is registered under this plate.',
          fields: [],
          provider: PROVIDER,
          checkedAt: new Date(),
        },
      };
    }

    const fields = [
      compareName('Registered owner', query.expectedOwnerName, owner),
    ];
    // Only compared when the applicant supplied one: a blank chassis number is
    // a gap in the form, not a disagreement with the registry.
    if (query.chassisNumber) {
      fields.push(
        compareExact(
          'Chassis number',
          query.chassisNumber,
          readString(body.body, 'license_plate', 'chassisNumber'),
        ),
      );
    }
    return {
      kind: 'answered',
      result: this.resultOf(
        'vehicle_registration',
        query.registrationNumber,
        fields,
      ),
    };
  }

  /**
   * The vendor answered a 2xx with an empty body.
   *
   * Today's behaviour, kept: a check whose payload cannot be read reads as no
   * record rather than as an outage, because QoreID signals "nothing found"
   * that way. Changing it would change onboarding outcomes, which this change
   * must not do.
   */
  private refused(
    check: KybVerificationCheck,
    reference: string,
  ): KycProviderOutcome {
    return {
      kind: 'answered',
      result: unavailable(check, reference, PROVIDER, 'The registry did not answer.'),
    };
  }

  private resultOf(
    check: KybCheckResult['check'],
    reference: string,
    fields: KybCheckResult['fields'],
  ): KybCheckResult {
    const verdict = verdictFrom(fields);
    return {
      check,
      verdict,
      reference,
      summary:
        verdict === 'match'
          ? 'Every checked field matched the registry.'
          : describeMismatch(fields),
      fields,
      provider: PROVIDER,
      checkedAt: new Date(),
    };
  }

  private async call(
    path: string,
    body: Record<string, string>,
  ): Promise<HttpOutcome> {
    // Token and check share one budget. They are two calls to the same vendor,
    // and giving each its own would let a QoreID check take twice the timeout
    // before Dojah is even tried — past the gateway's own read timeout, which
    // turns a recoverable failure into a 504 for the applicant.
    const deadline = Date.now() + this.config.kyc.providerTimeoutMs;
    const token = await this.accessToken(deadline);
    if (token.kind === 'failed') return token;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { kind: 'failed', reason: 'timeout' };

    const base = this.config.kyb.qoreid.baseUrl.replace(/\/+$/, '');
    const outcome = await requestJson(
      `${base}/v1/ng/${path}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${token.value}`,
        },
        body: JSON.stringify(body),
      },
      Math.max(deadline - Date.now(), 1),
    );
    return outcome;
  }

  /**
   * Cached until shortly before it expires.
   *
   * Every check would otherwise open with a token request, which doubles the
   * calls to a metered vendor and the time an applicant waits.
   */
  private async accessToken(
    deadline: number,
  ): Promise<
    { kind: 'ok'; value: string } | { kind: 'failed'; reason: KycProviderFailure }
  > {
    if (this.token && this.token.expiresAt > Date.now()) {
      return { kind: 'ok', value: this.token.value };
    }

    const { baseUrl, clientId, secret } = this.config.kyb.qoreid;
    const outcome = await requestJson(
      `${baseUrl.replace(/\/+$/, '')}/token`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientId, secret }),
      },
      Math.max(deadline - Date.now(), 1),
    );
    if (outcome.kind === 'failed') return outcome;

    const value = readString(outcome.body, 'accessToken');
    if (!value) {
      this.logger.warn('qoreid_token_request_failed');
      this.token = null;
      return { kind: 'failed', reason: 'token_error' };
    }

    const expiresIn = Number(readString(outcome.body, 'expiresIn') ?? 0);
    const lifetimeMs = (expiresIn > 0 ? expiresIn : 3600) * 1000;
    this.token = { value, expiresAt: Date.now() + lifetimeMs - 60_000 };
    return { kind: 'ok', value };
  }
}
