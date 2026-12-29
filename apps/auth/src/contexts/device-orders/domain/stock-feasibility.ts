/**
 * Units of one model are grouped by supplier: a ready partner serves only the states its
 * installers cover, platform units serve anywhere. A set of reservations fits when every
 * reserved unit can be matched to a distinct free unit its pickup can use (a max-flow check),
 * so reserving by quantity never promises the same unit twice.
 */
export type SupplierStock = { partnerId: string | null; free: number; states: string[] | null };
export type Demand = { place: string | null; quantity: number };

const key = (place: string | null) => (place ?? '').trim().toLowerCase();

export function serves(supplier: SupplierStock, place: string | null): boolean {
  if (supplier.states === null || !key(place)) return true;
  return supplier.states.some((s) => key(s) === key(place));
}

/** Most units the demands can take at once, each from a supplier that serves its place. */
export function maxServed(suppliers: SupplierStock[], demands: Demand[]): number {
  const places = [...new Map(demands.map((d) => [key(d.place), d.place])).values()];
  const want = places.map((p) => demands.filter((d) => key(d.place) === key(p)).reduce((n, d) => n + d.quantity, 0));
  const n = 2 + places.length + suppliers.length;
  const S = 0, T = n - 1;
  const cap: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  places.forEach((p, i) => {
    cap[S][1 + i] = want[i];
    suppliers.forEach((s, j) => { if (serves(s, p)) cap[1 + i][1 + places.length + j] = Number.MAX_SAFE_INTEGER; });
  });
  suppliers.forEach((s, j) => { cap[1 + places.length + j][T] = Math.max(0, s.free); });
  let flow = 0;
  for (;;) {
    const prev = new Array<number>(n).fill(-1);
    prev[S] = S;
    const queue = [S];
    while (queue.length && prev[T] < 0) {
      const u = queue.shift()!;
      for (let v = 0; v < n; v++) if (prev[v] < 0 && cap[u][v] > 0) { prev[v] = u; queue.push(v); }
    }
    if (prev[T] < 0) return flow;
    let push = Number.MAX_SAFE_INTEGER;
    for (let v = T; v !== S; v = prev[v]) push = Math.min(push, cap[prev[v]][v]);
    for (let v = T; v !== S; v = prev[v]) { cap[prev[v]][v] -= push; cap[v][prev[v]] += push; }
    flow += push;
  }
}

const total = (demands: Demand[]) => demands.reduce((n, d) => n + d.quantity, 0);

export function fits(suppliers: SupplierStock[], demands: Demand[]): boolean {
  return maxServed(suppliers, demands) === total(demands);
}

/** How many more units a new order at this place could reserve without breaking the ones already held. */
export function availableAt(suppliers: SupplierStock[], held: Demand[], place: string | null): number {
  const usable = suppliers.filter((s) => serves(s, place)).reduce((n, s) => n + Math.max(0, s.free), 0);
  return Math.max(0, maxServed(suppliers, [...held, { place, quantity: usable }]) - total(held));
}

/**
 * How many units to take from each supplier for one order, in the given preference order,
 * leaving the other reservations still able to fit. Null when the order cannot be filled that way.
 */
export function planAllocation(suppliers: SupplierStock[], others: Demand[], order: Demand): Map<string | null, number> | null {
  if (!fits(suppliers, [...others, order])) return null;
  const left = suppliers.map((s) => ({ ...s }));
  const plan = new Map<string | null, number>();
  let need = order.quantity;
  for (const s of left) {
    if (!need) break;
    if (!serves(s, order.place) || s.free <= 0) continue;
    let lo = 0, hi = Math.min(need, s.free);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const free = s.free;
      s.free = free - mid;
      const ok = fits(left, [...others, { place: order.place, quantity: need - mid }]);
      s.free = free;
      if (ok) lo = mid; else hi = mid - 1;
    }
    if (lo) { s.free -= lo; need -= lo; plan.set(s.partnerId, lo); }
  }
  return need ? null : plan;
}
