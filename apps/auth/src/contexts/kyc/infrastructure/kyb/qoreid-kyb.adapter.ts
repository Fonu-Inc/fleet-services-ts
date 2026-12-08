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
import {
  type KycProvider,
  type KycProviderFailure,
  KycProviderName,
  type KycProviderOutcome,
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

const PROVIDER = KycProviderName.QoreId;

/** Each type's path segment and response key; a new type also needs an onboarding entry. */
const IDENTITY_ENDPOINTS: Record<string, { path: string; record: string }> = {
  nin: { path: 'nin', record: 'nin' },
  drivers_licence: { path: 'driver-license', record: 'drivers_license' },
  passport: { path: 'passport', record: 'passport' },
};

/** CAC, NIN, licence, passport and plate; no TIN endpoint, and response fields are unverified live. */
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

    const parts = query.contactFullName.trim().split(/\s+/);
    const firstname = parts[0] ?? '';
    const lastname = parts.length > 1 ? parts[parts.length - 1] : '';
    const middlename = parts.slice(1, -1).join(' ');
    const body = await this.call(
      `identities/${endpoint.path}/${encodeURIComponent(query.identificationNumber)}`,
      { firstname, lastname, ...(middlename ? { middlename } : {}) },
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
        [
          registryFirst,
          readString(body.body, endpoint.record, 'middlename'),
          readString(body.body, endpoint.record, 'lastname'),
        ]
          .filter((part): part is string => part !== null && part !== '')
          .join(' '),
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
    // Blank stays blank: a gap in the form is not a disagreement.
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

  /** An empty 2xx is QoreID saying "no record"; reading it as an outage would change outcomes. */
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
    // One budget for token and check: two would outlast the gateway's 30s read timeout.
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
    // A revoked token would otherwise fail every call until the cached expiry.
    if (outcome.kind === 'failed' && outcome.reason === 'token_error') {
      this.token = null;
    }
    return outcome;
  }

  /** Cached until near expiry; every check would otherwise double the metered calls. */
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
