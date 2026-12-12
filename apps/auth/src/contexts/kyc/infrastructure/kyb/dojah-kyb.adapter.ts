import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import type {
  CacRegistrationQuery,
  IdentityQuery,
  KycCheckArgs,
  TaxIdentificationQuery,
} from '../../domain/kyc';
import {
  type KycProvider,
  KycProviderName,
  type KycProviderOutcome,
} from '../../domain/provider';
import {
  answered,
  compareExact,
  compareName,
  comparePersonName,
  type HttpOutcome,
  notFound,
  readString,
  requestJson,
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

  supports(...[check, query]: KycCheckArgs): boolean {
    switch (check) {
      case 'tax_identification':
        return true;
      case 'cac_registration':
        return companyTypeOf(query.rcNumber) !== null;
      case 'identity':
        return query.identificationType === 'nin';
      case 'vehicle_registration':
        return false;
    }
  }

  async verify(...[check, query]: KycCheckArgs): Promise<KycProviderOutcome> {
    switch (check) {
      case 'tax_identification':
        return this.taxIdentification(query);
      case 'cac_registration':
        return this.cacRegistration(query);
      case 'identity':
        return this.identity(query);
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
      return notFound('tax_identification', query.taxIdentificationNumber, PROVIDER, 'No taxpayer is registered under this number.');
    }

    const fields = [
      compareName('Taxpayer name', query.organizationName, taxpayerName),
      compareExact(
        'TIN',
        query.taxIdentificationNumber,
        readString(body.body, 'entity', 'tin'),
      ),
    ];
    return answered('tax_identification', query.taxIdentificationNumber, PROVIDER, fields);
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
      return notFound('cac_registration', query.rcNumber, PROVIDER, 'No company is registered under this number.');
    }

    const fields = [
      compareName('Company name', query.organizationName, companyName),
      compareExact(
        'RC number',
        query.rcNumber,
        readString(body.body, 'entity', 'rc_number'),
      ),
    ];
    return answered('cac_registration', query.rcNumber, PROVIDER, fields);
  }

  private async identity(query: IdentityQuery): Promise<KycProviderOutcome> {
    if (query.identificationType !== 'nin') return { kind: 'unsupported' };

    const body = await this.get(
      `kyc/nin?nin=${encodeURIComponent(query.identificationNumber)}`,
    );
    if (body.kind === 'failed') return body;

    const first = readString(body.body, 'entity', 'first_name');
    if (first === null) {
      return notFound('identity', query.identificationNumber, PROVIDER, 'No record is held for this identification number.');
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
      comparePersonName('Name on the identification', query.contactFullName, registryName),
    ];
    return answered('identity', query.identificationNumber, PROVIDER, fields);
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
