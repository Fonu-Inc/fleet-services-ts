/**
 * An identifier as it may appear in a log line or an audit row.
 *
 * Logs leave the pod and are read by people who have no business seeing an
 * applicant's NIN, so only the tail is kept: enough to tell two rows apart
 * while a request is being traced, not enough to be an identity.
 */
export function maskIdentifier(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) return '';
  // Short values are covered whole: keeping "the last four" of a four-character
  // number would be keeping all of it.
  if (trimmed.length <= 4) return '*'.repeat(trimmed.length);
  return `${'*'.repeat(trimmed.length - 4)}${trimmed.slice(-4)}`;
}
