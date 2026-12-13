const COMPANY_SUFFIXES =
  /\b(limited|ltd|plc|nigeria|nig|enterprises|enterprise|company|co|and|&)\b/g;

/** Case, punctuation and the usual company suffixes go, so "Arne Logistics Ltd" is "ARNE LOGISTICS LIMITED". */
export function normalizeCompanyName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[.,'’-]/g, ' ')
    .replace(COMPANY_SUFFIXES, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function companyNamesMatch(expected: string, actual: string | null): boolean {
  if (actual === null) return false;
  const left = normalizeCompanyName(expected);
  return left !== '' && left === normalizeCompanyName(actual);
}
