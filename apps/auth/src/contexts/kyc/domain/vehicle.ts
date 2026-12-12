/** A plate as a registry and a licence can both print it: upper case, no spaces or hyphens. */
export function normalizePlate(value: string): string {
  return value.replace(/[\s\-./]/g, '').toUpperCase();
}

function words(value: string): string[] {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/** Make or model, case-insensitive and word by word: every word of the shorter side appears in the longer. */
export function vehicleWordsMatch(expected: string, actual: string | null): boolean {
  if (actual === null) return false;
  const left = words(expected);
  const right = words(actual);
  if (left.length === 0 || right.length === 0) return false;
  if (left.join('') === right.join('')) return true;
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  return shorter.every((word) => longer.includes(word));
}
