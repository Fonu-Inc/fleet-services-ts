export const FUEL_BUDGET_PERIODS = ["daily", "weekly", "monthly"] as const;
export type BudgetPeriodType = (typeof FUEL_BUDGET_PERIODS)[number];
