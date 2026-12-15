import { BillingValidationError } from '@auth/onboarding/domain/billing-errors';
import { requirePositiveInt } from '@auth/onboarding/domain/billing-pricing';

const CODE_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
const MAX_COMPONENTS = 20;

export function requireCode(value: unknown): string {
  const code = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!CODE_PATTERN.test(code)) {
    throw new BillingValidationError(
      'code',
      'code must be 2 to 64 characters: lowercase letters, digits and underscores, starting with a letter',
    );
  }
  return code;
}

export function requireName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (name.length === 0 || name.length > 120) {
    throw new BillingValidationError('name', 'name must be 1 to 120 characters');
  }
  return name;
}

export function optionalDescription(value: unknown): string {
  if (value === undefined || value === null) return '';
  const description = typeof value === 'string' ? value.trim() : '';
  if (typeof value !== 'string' || description.length > 255) {
    throw new BillingValidationError(
      'description',
      'description must be at most 255 characters',
    );
  }
  return description;
}

export function requireValidityDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new BillingValidationError(
      'validityDays',
      'validityDays must be a whole number of at least 1',
    );
  }
  return value;
}

export function requireComponents(value: unknown): string[] {
  const valid =
    Array.isArray(value) &&
    value.length <= MAX_COMPONENTS &&
    value.every((item) => typeof item === 'string' && item.trim().length > 0 && item.length <= 120);
  if (!valid) {
    throw new BillingValidationError(
      'components',
      `components must be at most ${MAX_COMPONENTS} non-empty labels of up to 120 characters`,
    );
  }
  return (value as string[]).map((item) => item.trim());
}

export function requireMonthlyValidityDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 366) {
    throw new BillingValidationError('monthlyValidityDays', 'monthlyValidityDays must be a whole number from 1 to 366');
  }
  return value;
}

/** Null (or absent) means the plan is sold annually only. */
export function optionalMonthlyPrice(value: unknown): number | null {
  return value === undefined || value === null ? null : requirePositiveInt('perDeviceMonthlyNgn', value);
}

/** A plan code from its name, for plans created without one. */
export function deriveCode(name: string, suffix: string): string {
  let base = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(base)) base = `plan_${base}`.replace(/_+$/, '');
  const tail = `_${suffix}`;
  return `${base.slice(0, 64 - tail.length).replace(/_+$/, '')}${tail}`;
}

export type AnnualPrices = { perDeviceYear1Ngn: number | null; perDeviceRenewalNgn: number | null };

/** Both prices or neither; neither means the plan is not sold annually. */
export function optionalAnnualPrices(year1: unknown, renewal: unknown): AnnualPrices {
  const none = (value: unknown) => value === undefined || value === null;
  if (none(year1) && none(renewal)) return { perDeviceYear1Ngn: null, perDeviceRenewalNgn: null };
  if (none(year1) || none(renewal)) {
    throw new BillingValidationError('perDeviceYear1Ngn', 'perDeviceYear1Ngn and perDeviceRenewalNgn must be set together');
  }
  return {
    perDeviceYear1Ngn: requirePositiveInt('perDeviceYear1Ngn', year1),
    perDeviceRenewalNgn: requirePositiveInt('perDeviceRenewalNgn', renewal),
  };
}

export function requireSomeCycle(plan: { perDeviceYear1Ngn: number | null; perDeviceMonthlyNgn: number | null }) {
  if (plan.perDeviceYear1Ngn === null && plan.perDeviceMonthlyNgn === null) {
    throw new BillingValidationError('perDeviceMonthlyNgn', 'A plan needs a monthly price, an annual price or both');
  }
}

/** Components as the features list spells them; every label must be on the list. */
export function catalogComponents(components: string[], catalog: { name: string }[]): string[] {
  const byName = new Map(catalog.map((feature) => [feature.name.toLowerCase(), feature.name]));
  const unknown = components.filter((component) => !byName.has(component.toLowerCase()));
  if (unknown.length > 0) {
    throw new BillingValidationError('components', `Not on the plan features list: ${unknown.join(', ')}`);
  }
  return [...new Set(components.map((component) => byName.get(component.toLowerCase()) as string))];
}

export function upcomingComponents(components: string[] | null, catalog: { name: string; status: string }[]): string[] {
  const upcoming = new Set(catalog.filter((f) => f.status === 'upcoming').map((f) => f.name.toLowerCase()));
  return (components ?? []).filter((component) => upcoming.has(component.toLowerCase()));
}
