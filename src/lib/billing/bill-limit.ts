/** The web app's bills-per-financial-year limit. The Windows app has none. */
export interface BillUsage {
  used: number;
  limit: number;
}

/** Warn from this share of the limit. */
export const BILL_WARNING_AT = 0.8;

export interface BillLimitNotice {
  full: boolean;
  text: string;
}

const count = (n: number) => n.toLocaleString("en-IN");

/** What the shop is told, or null while there is plenty left. */
export function billLimitNotice(usage: BillUsage | null): BillLimitNotice | null {
  if (!usage) return null;
  const { used, limit } = usage;
  if (used >= limit) {
    return {
      full: true,
      text: `You have used all ${count(limit)} bills for this financial year. Ask your administrator to raise the limit or upgrade your plan.`,
    };
  }
  if (used < limit * BILL_WARNING_AT) return null;
  return {
    full: false,
    text: `${count(limit - used)} of ${count(limit)} bills left for this financial year (April to March).`,
  };
}
