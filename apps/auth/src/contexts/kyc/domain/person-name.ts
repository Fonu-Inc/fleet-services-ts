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

/** `middle` null: there is no middle name; undefined: not known (a card without a middle-name label). */
export type PersonNameParts = { first: string; middle?: string | null; last: string };
export type PersonNamePart = keyof PersonNameParts;

export const PERSON_NAME_PART_LABEL: Record<PersonNamePart, string> = {
  first: 'first name',
  middle: 'middle name',
  last: 'surname',
};

/** "First Middle Last". */
export function joinPersonName(parts: PersonNameParts): string {
  return [parts.first, parts.middle, parts.last].map((part) => part?.trim() ?? '').filter(Boolean).join(' ');
}

/**
 * The first part, surname first, that differs between the two names, each part compared only
 * with the same part on the other side. A middle name on one side only is a difference; a
 * middle name nobody knows is not compared.
 */
export function personNamePartMismatch(expected: PersonNameParts, actual: PersonNameParts): PersonNamePart | null {
  const order: PersonNamePart[] = ['last', 'first', 'middle'];
  return order.find((part) => {
    if (part === 'middle' && (expected.middle === undefined || actual.middle === undefined)) return false;
    const left = normalizePersonName(expected[part] ?? '');
    const right = normalizePersonName(actual[part] ?? '');
    return part === 'middle' ? left !== right : left === '' || left !== right;
  }) ?? null;
}

/** Each part against its own role: surname to surname, first to first, middle to middle. */
export function personNamePartsMatch(expected: PersonNameParts, actual: PersonNameParts): boolean {
  return personNamePartMismatch(expected, actual) === null;
}
