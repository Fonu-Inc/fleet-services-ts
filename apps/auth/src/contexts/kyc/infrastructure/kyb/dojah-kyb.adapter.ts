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
import type { KycProvider, KycProviderOutcome } from '../../domain/provider';
import {
  compareExact,
  compareName,
  describeMismatch,
  type HttpOutcome,
  readString,
  requestJson,
  verdictFrom,
} from './kyb-http';

const PROVIDER = 'dojah';

/**
 * The CAC registration prefixes, mapped to the company type Dojah's CAC lookup
 * demands as a second parameter.
 *
 * Taken from the identifier the applicant already supplies rather than from a
 * new field: the prefix is part of the RC number itself and onboarding already
 * validates it. A number with no prefix this recognises is not sent to Dojah —
 * guessing the type would ask the registry about a different kind of entity and
 * read the answer as a contradiction.
 */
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

/**
 * Dojah: the TIN check QoreID has no endpoint for, and a fallback for CAC and
 * NIN.
 *
 * It answers CAC and identity as well, but only when the leading provider
 * fails: two providers answering the same check at once would mean two answers
 * to reconcile and two bills for one question.
 *
 * Not answered here, deliberately:
 * - driver's licence, because Dojah's lookup takes a date of birth the
 *   application does not collect, and inventing one would check a stranger;
 * - passport, because the endpoint's required parameters are not confirmed
 *   against an account, and a wrong guess would read as a mismatch;
 * - vehicle registration, which Dojah does not offer.
 *
 * Response field names come from Dojah's published documentation and have not
 * been exercised against a live account.
 */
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

    // First and last name only, exactly as QoreID compares them. Dojah holds a
    // middle name for most NIN records and QoreID's middle-name field is
    // unverified, so comparing it on one path would mean the same applicant
    // got a different verdict depending on which provider answered — the one
    // thing failover must never change. Both providers therefore ignore the
    // middle name until QoreID's mapping is confirmed against a live account.
    const registryName = [first, readString(body.body, 'entity', 'last_name')]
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
