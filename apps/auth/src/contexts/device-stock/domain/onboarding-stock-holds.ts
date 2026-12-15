import type { StockSelection } from './onboarding-stock-alternatives';

type ReviewLine = {
  requestId: string; requested: number; originalNow: number; waiting: number;
  options: { modelId: string; available: number }[];
};

/** A paid line as recorded on the order: which request it fills and with which model. */
export type PaidStockLine = { requestId: string; modelId: string; manufacturer: string; model: string; quantity: number; replacement: boolean };

/** Whether every picked unit is still in stock; soft holds by others never count against it. */
export function gateShortLines<T extends ReviewLine>(lines: T[]): T[] {
  return lines.filter((line) => line.waiting > 0);
}

/** Compatible in-stock models covering each line's gap, largest stock first; empty when nothing fits. */
export function proposeMix(lines: ReviewLine[]): StockSelection[] {
  const left = new Map<string, number>();
  const selections: StockSelection[] = [];
  for (const line of lines) {
    let gap = line.requested - line.originalNow;
    const options = [...line.options].sort((a, b) => b.available - a.available || a.modelId.localeCompare(b.modelId));
    for (const option of options) {
      if (gap < 1) break;
      const free = left.get(option.modelId) ?? option.available;
      const take = Math.min(gap, free);
      if (take < 1) continue;
      left.set(option.modelId, free - take);
      selections.push({ requestId: line.requestId, modelId: option.modelId, quantity: take });
      gap -= take;
    }
  }
  return selections;
}

/** Only once per drop: silent while already told, until the applicant picks again. */
export function dropNoticeDue(need: number, available: number, alreadyNotified: boolean): boolean {
  return need > 0 && available < need && !alreadyNotified;
}

/**
 * The unallocated share of what was paid, rounded down so the total refunded never exceeds the payment.
 * The account-level part (plan, Telecom Master SIM) is kept unless no device is delivered.
 */
export function shortfallRefundKobo(amountKobo: number, deviceCount: number, short: number, accountKobo = 0): number {
  if (deviceCount < 1 || short < 1) return 0;
  if (short >= deviceCount) return amountKobo;
  return Math.floor(((amountKobo - Math.min(accountKobo, amountKobo)) * short) / deviceCount);
}

export function isPaidStockLine(line: unknown): line is PaidStockLine {
  const l = line as Partial<PaidStockLine> | null;
  return !!l && typeof l.requestId === 'string' && typeof l.modelId === 'string' && Number.isInteger(l.quantity) && (l.quantity ?? 0) > 0;
}
