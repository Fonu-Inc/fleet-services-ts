import type { CheckedId, LivenessIdentity, LivenessResult } from './liveness';

const REASONS = {
  other_face: 'The face does not match the ID registry photo.',
  other_id: 'The check was taken with a different ID number from the one on this KYC.',
  unknown_face: 'The provider did not say whether the face matches the ID registry photo.',
  unknown_id: 'The ID the provider checked could not be compared with the one on this KYC.',
} as const;

/** Letters and digits only; null for a masked or malformed number, which proves nothing either way. */
function comparable(type: string, value: string | null): string | null {
  const id = (value ?? '').replace(/[\s/-]/g, '').toUpperCase();
  if (!/^[A-Z0-9]{6,20}$/.test(id) || (type === 'nin' && !/^\d{11}$/.test(id))) return null;
  return id;
}

/** Whether the provider checked the ID on the KYC. Another type of ID, or none reported, cannot be compared. */
export function compareIds(saved: LivenessIdentity, checked: CheckedId | null): 'same' | 'different' | 'unknown' {
  const type = saved.identificationType;
  if (!type || !checked || checked.type !== type) return 'unknown';
  const [ours, theirs] = [comparable(type, saved.identificationNumber), comparable(type, checked.number)];
  if (!ours || !theirs) return 'unknown';
  return ours === theirs ? 'same' : 'different';
}

/**
 * The one rule for every provider. A pass stands only for the face and the ID on the KYC: a contradiction
 * fails it, and anything the provider left open goes to a person.
 */
export function heldToKyc(result: LivenessResult, saved: LivenessIdentity): LivenessResult {
  if (result.status !== 'passed') return result;
  const ids = compareIds(saved, result.checkedId);
  if (result.face === 'not_matched') return { ...result, status: 'failed', reason: REASONS.other_face };
  if (ids === 'different') return { ...result, status: 'failed', reason: REASONS.other_id };
  const open = [
    ...(result.face === 'unknown' ? [REASONS.unknown_face] : []),
    ...(ids === 'unknown' ? [REASONS.unknown_id] : []),
  ];
  return open.length ? { ...result, status: 'review', reason: open.join(' ') } : result;
}
