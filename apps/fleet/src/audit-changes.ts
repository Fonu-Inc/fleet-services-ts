export type FieldChange = { from: unknown; to: unknown };

const comparable = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

/** Fields the payload sets to a value different from `before`, as { from, to }. */
export function changedFields(before: Record<string, unknown> | null, payload: Record<string, unknown>): Record<string, FieldChange> {
  const changes: Record<string, FieldChange> = {};
  for (const [key, to] of Object.entries(payload)) {
    if (to === undefined) continue;
    const from = before ? before[key] ?? null : null;
    if (comparable(from) !== comparable(to)) changes[key] = { from, to };
  }
  return changes;
}

export function fieldLabel(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
