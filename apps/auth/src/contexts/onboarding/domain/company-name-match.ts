// Mirrored in fleet-web packages/app-core/src/apply/companyName.ts; keep the two in step.

/** Lowercase, accents and punctuation dropped, single spaces. Word order and every word kept. */
export function normalizeCompanyName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}

/** Word for word: only case, accents, punctuation and spacing may differ. */
export function companyNameMatches(typed: string, companyName: string): boolean {
  const a = normalizeCompanyName(typed);
  return a !== '' && a === normalizeCompanyName(companyName);
}

export function indemnityCompanyNameMessage(companyName: string): string {
  return `Company name on the indemnity form must be "${companyName}", exactly as on your application`;
}
