/**
 * A person's name reduced to what an ID card and a form can both say: case,
 * accents, punctuation and spacing go; words and their order stay.
 */
export function normalizePersonName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Word for word, in order. */
export function personNamesMatch(expected: string, actual: string | null): boolean {
  if (actual === null) return false;
  const left = normalizePersonName(expected);
  return left !== '' && left === normalizePersonName(actual);
}
