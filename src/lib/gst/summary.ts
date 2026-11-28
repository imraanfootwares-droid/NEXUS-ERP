/**
 * The particulars a GST invoice shows besides its item lines (CGST Rules, rule 46):
 * tax by HSN code and rate, the states involved, and reverse charge.
 */

export interface TaxedLine {
  hsn_code?: string | null;
  gst_rate: number;
  taxable_value?: number;
  cgst?: number;
  sgst?: number;
  igst?: number;
}

export interface TaxSummaryRow {
  hsn: string;
  rate: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
}

const paise = (n: number | undefined) => Math.round(Number(n || 0) * 100);

/** One row for every HSN code and tax rate on the bill, added up in whole paise. */
export function taxSummary(lines: TaxedLine[]): { rows: TaxSummaryRow[]; total: Omit<TaxSummaryRow, "hsn" | "rate"> } {
  const rows = new Map<string, TaxSummaryRow>();
  for (const line of lines) {
    const hsn = line.hsn_code?.trim() || "—";
    const rate = Number(line.gst_rate || 0);
    const key = `${hsn}|${rate}`;
    const row = rows.get(key) ?? { hsn, rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    row.taxable += paise(line.taxable_value);
    row.cgst += paise(line.cgst);
    row.sgst += paise(line.sgst);
    row.igst += paise(line.igst);
    rows.set(key, row);
  }
  const total = { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
  const list = [...rows.values()].map((row) => {
    total.taxable += row.taxable;
    total.cgst += row.cgst;
    total.sgst += row.sgst;
    total.igst += row.igst;
    return { ...row, taxable: row.taxable / 100, cgst: row.cgst / 100, sgst: row.sgst / 100, igst: row.igst / 100 };
  });
  return {
    rows: list,
    total: { taxable: total.taxable / 100, cgst: total.cgst / 100, sgst: total.sgst / 100, igst: total.igst / 100 },
  };
}

/** The tax rate to name beside a total: only when every line shares it. */
export function sharedRate(lines: TaxedLine[], halves: 1 | 2): string {
  const rates = [...new Set(lines.map((l) => Number(l.gst_rate || 0)))];
  return rates.length === 1 && rates[0] > 0 ? `${rates[0] / halves}%` : "";
}

/** "Tamil Nadu (33)" for a GST number or a state code; null when unknown. */
export function stateLabel(gstinOrCode: string | null | undefined, states: Record<string, string>): string | null {
  const code = (gstinOrCode || "").trim().slice(0, 2);
  return states[code] ? `${states[code]} (${code})` : null;
}

export const GOODS_COPIES = ["ORIGINAL FOR RECIPIENT", "DUPLICATE FOR TRANSPORTER", "TRIPLICATE FOR SUPPLIER"] as const;

/** From this value an unregistered buyer's name, address and state must be on the invoice. */
export const BUYER_DETAILS_FROM = 50_000;
