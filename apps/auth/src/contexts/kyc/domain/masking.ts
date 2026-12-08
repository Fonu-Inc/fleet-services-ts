/** Logs leave the pod, so only the tail is kept. */
export function maskIdentifier(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) return '';
  // Short values are covered whole: the last four of four is all of it.
  if (trimmed.length <= 4) return '*'.repeat(trimmed.length);
  return `${'*'.repeat(trimmed.length - 4)}${trimmed.slice(-4)}`;
}
