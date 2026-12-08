import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import type {
  CacRegistrationQuery,
  IdentityQuery,
  KybCheckResult,
  KybVerificationCheck,
  KycCheckQuery,
  TaxIdentificationQuery,
} from '../../domain/kyc';
import {
  type KycProvider,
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
  verdictFrom,
} from './kyb-http';

const PROVIDER = KycProviderName.Dojah;

/** Derived from the RC prefix: guessing the entity type would ask about a different entity. */
const COMPANY_TYPES: readonly { prefix: string; companyType: string }[] = [
  { prefix: 'RC', companyType: 'COMPANY' },
  { prefix: 'BN', companyType: 'BUSINESS_NAME' },
  { prefix: 'IT', companyType: 'INCORPORATED_TRUSTEES' },
  { prefix: 'LLP', companyType: 'LIMITED_LIABILITY_PARTNERSHIP' },
  { prefix: 'LP', companyType: 'LIMITED_PARTNERSHIP' },
];

function companyTypeOf(rcNumber: string): string | null {
  const normalised = rcNumber.replace(/\s+/g, '').toUpperCase();
  return (
    COMPANY_TYPES.find((entry) => normalised.startsWith(entry.prefix))
      ?.companyType ?? null
  );
}

/** TIN (QoreID has no endpoint) and a CAC/NIN fallback; response fields are unverified live. */
@Injectable()
export class DojahKybAdapter implements KycProvider {
  readonly name = PROVIDER;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  get configured(): boolean {
    const { appId, secretKey } = this.config.kyb.dojah;
    return appId.length > 0 && secretKey.length > 0;
  }

  supports(check: KybVerificationCheck, query: KycCheckQuery): boolean {
    if (!this.configured) return false;
    switch (check) {
      case 'tax_identification':
        return true;
      case 'cac_registration':
        return companyTypeOf((query as CacRegistrationQuery).rcNumber) !== null;
      case 'identity':
        return (query as IdentityQuery).identificationType === 'nin';
      case 'vehicle_registration':
        return false;
    }
  }

  async verify(
    check: KybVerificationCheck,
    query: KycCheckQuery,
  ): Promise<KycProviderOutcome> {
    if (!this.supports(check, query)) return { kind: 'unsupported' };
    switch (check) {
      case 'tax_identification':
        return this.taxIdentification(query as TaxIdentificationQuery);
      case 'cac_registration':
        return this.cacRegistration(query as CacRegistrationQuery);
      case 'identity':
        return this.identity(query as IdentityQuery);
      case 'vehicle_registration':
        return { kind: 'unsupported' };
    }
  }

  private async taxIdentification(
    query: TaxIdentificationQuery,
  ): Promise<KycProviderOutcome> {
    const body = await this.get(
      `kyc/tin?tin=${encodeURIComponent(query.taxIdentificationNumber)}`,
    );
    if (body.kind === 'failed') return body;

    const taxpayerName = readString(body.body, 'entity', 'taxpayer_name');
    if (taxpayerName === null) {
      return {
        kind: 'answered',
        result: {
          check: 'tax_identification',
          verdict: 'not_found',
          reference: query.taxIdentificationNumber,
          summary: 'No taxpayer is registered under this number.',
          fields: [],
          provider: PROVIDER,
          checkedAt: new Date(),
        },
      };
    }

    const fields = [
      compareName('Taxpayer name', query.organizationName, taxpayerName),
      compareExact(
        'TIN',
        query.taxIdentificationNumber,
        readString(body.body, 'entity', 'tin'),
      ),
    ];
    return {
      kind: 'answered',
      result: this.resultOf(
        'tax_identification',
        query.taxIdentificationNumber,
        fields,
      ),
    };
  }

  private async cacRegistration(
    query: CacRegistrationQuery,
  ): Promise<KycProviderOutcome> {
    const companyType = companyTypeOf(query.rcNumber);
    if (!companyType) return { kind: 'unsupported' };

    const body = await this.get(
      `kyc/cac/basic?rc_number=${encodeURIComponent(query.rcNumber)}&company_type=${encodeURIComponent(companyType)}`,
    );
    if (body.kind === 'failed') return body;

    const companyName = readString(body.body, 'entity', 'company_name');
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
        readString(body.body, 'entity', 'rc_number'),
      ),
    ];
    return {
      kind: 'answered',
      result: this.resultOf('cac_registration', query.rcNumber, fields),
    };
  }

  private async identity(query: IdentityQuery): Promise<KycProviderOutcome> {
    if (query.identificationType !== 'nin') return { kind: 'unsupported' };

    const body = await this.get(
      `kyc/nin?nin=${encodeURIComponent(query.identificationNumber)}`,
    );
    if (body.kind === 'failed') return body;

    const first = readString(body.body, 'entity', 'first_name');
    if (first === null) {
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

    // Full name as printed on the ID: first, middle when the registry returns it, last.
    const registryName = [
      first,
      readString(body.body, 'entity', 'middle_name'),
      readString(body.body, 'entity', 'last_name'),
    ]
      .filter((part): part is string => part !== null)
      .join(' ');

    const fields = [
      compareName('Name on the identification', query.contactFullName, registryName),
    ];
    return {
      kind: 'answered',
      result: this.resultOf('identity', query.identificationNumber, fields),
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

  private async get(path: string): Promise<HttpOutcome> {
    const { baseUrl, appId, secretKey } = this.config.kyb.dojah;
    return requestJson(
      `${baseUrl.replace(/\/+$/, '')}/api/v1/${path}`,
      {
        method: 'GET',
        headers: {
          accept: 'application/json',
          AppId: appId,
          Authorization: secretKey,
        },
      },
      this.config.kyc.providerTimeoutMs,
    );
  }
}
