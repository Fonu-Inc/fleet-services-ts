import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import type {
  CacRegistrationQuery,
  IdentityQuery,
  KybVerificationCheck,
  TaxIdentificationQuery,
  KycCheckArgs,
  KycIdentificationType,
  VehicleRegistrationQuery,
} from '../../domain/kyc';
import {
  type KycProvider,
  type KycProviderFailure,
  KycProviderName,
  type KycProviderOutcome,
} from '../../domain/provider';
import {
  answered,
  compareExact,
  compareName,
  comparePersonNameByRole,
  type HttpOutcome,
  type KybFieldComparison,
  notFound,
  readString,
  requestJson,
  unavailable,
} from './kyb-http';
import { vehicleWordsMatch } from '../../domain/vehicle';

type TokenOutcome =
  | { kind: 'ok'; value: string }
  | { kind: 'failed'; reason: KycProviderFailure };

const PROVIDER = KycProviderName.QoreId;

/** Each type's path segment and response key; a new type also needs an onboarding entry. */
const IDENTITY_ENDPOINTS: Record<KycIdentificationType, { path: string; record: string }> = {
  nin: { path: 'nin', record: 'nin' },
  drivers_licence: { path: 'driver-license', record: 'drivers_license' },
  passport: { path: 'passport', record: 'passport' },
};

// An own-key check: `in` would also accept "constructor" from an unchecked caller.
const hasEndpoint = (type: string): boolean =>
  Object.prototype.hasOwnProperty.call(IDENTITY_ENDPOINTS, type);

/** CAC, TIN, NIN, licence, passport and plate; response fields are unverified live. */
@Injectable()
export class QoreIdKybAdapter implements KycProvider {
  readonly name = PROVIDER;
  private readonly logger = new Logger(QoreIdKybAdapter.name);
  private token: { value: string; expiresAt: number } | null = null;
  private tokenRequest: Promise<TokenOutcome> | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  get configured(): boolean {
    const { clientId, secret } = this.config.kyb.qoreid;
    return clientId.length > 0 && secret.length > 0;
  }

  supports(...[check, query]: KycCheckArgs): boolean {
    switch (check) {
      case 'cac_registration':
      case 'tax_identification':
      case 'vehicle_registration':
        return true;
      case 'identity':
        return hasEndpoint(query.identificationType);
    }
  }

  async verify(...[check, query]: KycCheckArgs): Promise<KycProviderOutcome> {
    switch (check) {
      case 'cac_registration':
        return this.cacRegistration(query);
      case 'identity':
        return this.identity(query);
      case 'vehicle_registration':
        return this.vehicleRegistration(query);
      case 'tax_identification':
        return this.taxIdentification(query);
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
      return this.noAnswer('cac_registration', query.rcNumber);
    }

    const companyName = readString(body.body, 'cac', 'companyName');
    if (companyName === null) {
      return notFound('cac_registration', query.rcNumber, PROVIDER, 'No company is registered under this number.');
    }

    const fields = [
      compareName('Company name', query.organizationName, companyName),
      compareExact(
        'RC number',
        query.rcNumber,
        readString(body.body, 'cac', 'rcNumber'),
      ),
    ];
    return answered('cac_registration', query.rcNumber, PROVIDER, fields);
  }

  /** FIRS answers by TIN alone; the taxpayer name it returns is compared here. */
  private async taxIdentification(
    query: TaxIdentificationQuery,
  ): Promise<KycProviderOutcome> {
    const tin = query.taxIdentificationNumber;
    const body = await this.call(`identities/tin/${encodeURIComponent(tin)}`, null, 'v2');
    if (body.kind === 'failed') return body;
    if (body.body === null) return this.noAnswer('tax_identification', tin);

    const taxpayerName = readString(body.body, 'tin', 'taxpayerName');
    if (taxpayerName === null) {
      return notFound('tax_identification', tin, PROVIDER, 'No taxpayer is registered under this TIN.');
    }
    const fields = [compareName('Taxpayer name', query.organizationName, taxpayerName)];
    return answered('tax_identification', tin, PROVIDER, fields);
  }

  private async identity(query: IdentityQuery): Promise<KycProviderOutcome> {
    if (!hasEndpoint(query.identificationType)) return { kind: 'unsupported' };
    const endpoint = IDENTITY_ENDPOINTS[query.identificationType];

    const parts = query.contactFullName.trim().split(/\s+/);
    const firstname = query.contactNameParts?.first ?? parts[0] ?? '';
    const lastname = query.contactNameParts?.last ?? (parts.length > 1 ? parts[parts.length - 1] : '');
    const middlename = query.contactNameParts ? query.contactNameParts.middle ?? '' : parts.slice(1, -1).join(' ');
    const body = await this.call(
      `identities/${endpoint.path}/${encodeURIComponent(query.identificationNumber)}`,
      { firstname, lastname, ...(middlename ? { middlename } : {}) },
    );
    if (body.kind === 'failed') return body;
    if (body.body === null) {
      return this.noAnswer('identity', query.identificationNumber);
    }

    const registryFirst = readString(body.body, endpoint.record, 'firstname');
    if (registryFirst === null) {
      return notFound('identity', query.identificationNumber, PROVIDER, 'No record is held for this identification number.');
    }

    const fields = [
      comparePersonNameByRole(
        'Name on the identification',
        { fullName: query.contactFullName, parts: query.contactNameParts },
        {
          first: registryFirst,
          middle: readString(body.body, endpoint.record, 'middlename'),
          last: readString(body.body, endpoint.record, 'lastname'),
        },
      ),
    ];
    return answered('identity', query.identificationNumber, PROVIDER, fields);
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
      return this.noAnswer('vehicle_registration', query.registrationNumber);
    }

    const owner = [
      readString(body.body, 'license_plate', 'firstname'),
      readString(body.body, 'license_plate', 'lastname'),
    ]
      .filter((part): part is string => part !== null)
      .join(' ');

    if (owner.length === 0) {
      return notFound('vehicle_registration', query.registrationNumber, PROVIDER, 'No vehicle is registered under this plate.');
    }

    const fields: KybFieldComparison[] = query.expectedOwnerName === null ? [] : [compareName('Registered owner', query.expectedOwnerName, owner)];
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
    const make = readString(body.body, 'license_plate', 'vehicleMake') ?? readString(body.body, 'license_plate', 'make');
    if (query.make && make) {
      fields.push({ name: 'Vehicle make', expected: query.make, actual: make, matched: vehicleWordsMatch(query.make, make) });
    }
    return answered('vehicle_registration', query.registrationNumber, PROVIDER, fields);
  }

  /** An empty 2xx answers nothing either way, so a person decides; it is not counted as an outage. */
  private noAnswer(
    check: KybVerificationCheck,
    reference: string,
  ): KycProviderOutcome {
    return {
      kind: 'answered',
      result: unavailable(check, reference, PROVIDER, 'The registry did not answer.'),
    };
  }

  /** A null body is a GET; the rest are POSTs. */
  private async call(
    path: string,
    body: Record<string, string> | null,
    version: 'v1' | 'v2' = 'v1',
  ): Promise<HttpOutcome> {
    // One budget for token and check: two would outlast the gateway's 30s read timeout.
    const deadline = Date.now() + this.config.kyc.providerTimeoutMs;
    const token = await this.accessToken(deadline);
    if (token.kind === 'failed') return token;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { kind: 'failed', reason: 'timeout' };

    const base = this.config.kyb.qoreid.baseUrl.replace(/\/+$/, '');
    const outcome = await requestJson(
      `${base}/${version}/ng/${path}`,
      body === null
        ? { method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${token.value}` } }
        : {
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

  /** Cached until near expiry, and shared by parallel checks: every token request is metered. */
  private async accessToken(deadline: number): Promise<TokenOutcome> {
    if (this.token && this.token.expiresAt > Date.now()) {
      return { kind: 'ok', value: this.token.value };
    }
    this.tokenRequest ??= this.requestToken(deadline).finally(() => {
      this.tokenRequest = null;
    });
    return this.tokenRequest;
  }

  private async requestToken(deadline: number): Promise<TokenOutcome> {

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
