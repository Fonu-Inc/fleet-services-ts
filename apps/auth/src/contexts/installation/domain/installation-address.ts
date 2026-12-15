/** Joins address parts once: a part already named earlier (e.g. the area inside the street line) is dropped. */
export function formatAddress(...parts: Array<string | null | undefined>): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const segment of parts.flatMap((part) => (part ?? '').split(','))) {
    const value = segment.trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    kept.push(value);
  }
  return kept.join(', ');
}

export function orderAddress(order: { addressLine: string; city: string; state: string }): string {
  return formatAddress(order.addressLine, order.city, order.state);
}
