import { calculateInvoiceGst, type CalcInvoiceOutput, type HsnRuleInput } from "@/lib/gst/calculator";
import type { InvoiceType, SupplyType, TaxMode } from "@/types/database";

export interface ReplacementVariant {
  variant_id: string;
  product_name: string;
  sku: string | null;
  hsn_code: string | null;
  gst_rate: number;
  selling_price: number;
  wholesale_price?: number;
  hsn_rule?: HsnRuleInput | null;
}

export interface ReplacementInput {
  /** The bill the goods are being exchanged from. */
  invoiceType: InvoiceType;
  taxMode: TaxMode;
  supplyType: SupplyType;
  qty: number;
  variant: ReplacementVariant;
  wholesaleCustomer?: boolean;
}

/**
 * Prices a replacement item exactly as the billing screen would on the original
 * bill: same bill type, same tax handling, same place of supply. Used by both the
 * return window and the server, so the amount shown is the amount charged.
 */
export function calculateReplacement(input: ReplacementInput): CalcInvoiceOutput & { unit_price: number } {
  const v = input.variant;
  const unitPrice =
    input.wholesaleCustomer && Number(v.wholesale_price ?? 0) > 0 ? Number(v.wholesale_price) : Number(v.selling_price || 0);
  const invoiceType: InvoiceType = input.invoiceType === "estimate_bill_of_supply" ? "estimate_bill_of_supply" : "sale";
  const result = calculateInvoiceGst({
    invoice_type: invoiceType,
    tax_mode: invoiceType === "estimate_bill_of_supply" ? "none" : input.taxMode,
    branch_state_code: "home",
    place_of_supply_state_code: input.supplyType === "inter_state" ? "away" : "home",
    items: [
      {
        variant_id: v.variant_id,
        product_name: v.product_name,
        sku: v.sku,
        hsn_code: v.hsn_code,
        qty: input.qty,
        unit_price: unitPrice,
        hsn_rule: v.hsn_rule ?? undefined,
        fallback_gst_rate: Number(v.gst_rate || 0),
      },
    ],
  });
  return { ...result, unit_price: unitPrice };
}

const paise = (n: number) => Math.round((n || 0) * 100);

/** How the calculator shares a bill discount between lines (largest line takes the odd paise). */
function shareOut(billDiscount: number, after: number[]): number[] {
  const total = after.reduce((sum, a) => sum + a, 0);
  const shares = after.map((a) => (total > 0 ? Math.floor((billDiscount * a) / total) : 0));
  const remainder = billDiscount - shares.reduce((sum, v) => sum + v, 0);
  if (remainder > 0 && after.length > 0) {
    let largest = 0;
    for (let i = 1; i < after.length; i++) if (after[i] > after[largest]) largest = i;
    shares[largest] += remainder;
  }
  return shares;
}

/**
 * A saved line's discount includes its share of the whole-bill discount. This
 * separates the two exactly, so opening a bill again does not take the bill
 * discount twice.
 */
export function lineDiscountsWithoutBillDiscount(
  lines: Array<{ qty: number; unit_price: number; discount_amount: number }>,
  billDiscountType: "percent" | "flat" | null,
  billDiscountValue: number
): number[] {
  const rows = lines.map((l) => {
    const gross = Math.round(paise(l.unit_price) * l.qty);
    const discount = Math.min(gross, paise(l.discount_amount));
    return { gross, discount, net: gross - discount };
  });
  const saved = rows.map((r) => r.discount / 100);
  if (!billDiscountType || !(billDiscountValue > 0)) return saved;

  const netTotal = rows.reduce((sum, r) => sum + r.net, 0);
  // Nothing left to charge: the bill discount covered everything.
  if (netTotal <= 0) return rows.map(() => 0);

  // The bill discount in paise, worked back from what was left to charge.
  let candidates: number[];
  if (billDiscountType === "flat") {
    candidates = [paise(billDiscountValue)];
  } else {
    const fraction = Math.min(99.99, billDiscountValue) / 100;
    const estimate = Math.round((netTotal * fraction) / (1 - fraction));
    candidates = [0, -1, 1, -2, 2]
      .map((step) => estimate + step)
      .filter((d) => Math.round(((netTotal + d) * Math.min(100, billDiscountValue)) / 100) === d);
  }

  for (const billDiscount of candidates) {
    const total = netTotal + billDiscount;
    // Each line's share, solved from what was left on that line. Two amounts can
    // fit; the one leaving no discount, or a round one, is what was typed.
    const floors = rows.map((r) => {
      const estimate = Math.floor((billDiscount * r.net) / netTotal);
      const fits = [0, -1, 1, -2, 2]
        .map((step) => estimate + step)
        .filter((v) => v >= 0 && Math.floor((billDiscount * (r.net + v)) / total) === v);
      return (
        fits.find((v) => v === r.discount) ??
        fits.find((v) => (r.discount - v) % 50 === 0) ??
        fits[0] ??
        estimate
      );
    });
    // Try the biggest lines as the one that took the odd paise, and check the answer.
    const order = rows.map((_, i) => i).sort((x, y) => rows[y].net - rows[x].net || x - y);
    for (const largest of order) {
      const shares = [...floors];
      shares[largest] = billDiscount - floors.reduce((sum, v, i) => (i === largest ? sum : sum + v), 0);
      const own = rows.map((r, i) => r.discount - shares[i]);
      if (own.some((o, i) => o < 0 || o > rows[i].gross)) continue;
      const check = shareOut(billDiscount, rows.map((r, i) => r.gross - own[i]));
      if (check.every((v, i) => v === shares[i])) return own.map((o) => o / 100);
    }
  }

  // Saved amounts that do not follow the calculator (older data): share by value.
  const estimate =
    billDiscountType === "flat"
      ? paise(billDiscountValue)
      : Math.round((netTotal * billDiscountValue) / Math.max(0.01, 100 - billDiscountValue));
  return rows.map((r) => Math.max(0, r.discount - Math.round((estimate * r.net) / netTotal)) / 100);
}

/** Turns a database or server error from billing into words a shop owner can act on. */
export function billErrorMessage(err: unknown, items: Array<Record<string, unknown>> = []): string {
  const fallback = "The bill could not be saved. Please try again.";
  const raw = err instanceof Error ? err.message : "";
  const stock = raw.match(/INSUFFICIENT_STOCK: variant ([0-9a-f-]+) has (-?[\d.]+)/i);
  if (stock) {
    const item = items.find((i) => i.variant_id === stock[1]);
    const name = item ? String(item.product_name ?? "an item") : "an item";
    return `Not enough stock for ${name}: ${Number(stock[2])} in stock. Add stock, reduce the quantity, or allow billing beyond stock in Settings.`;
  }
  const code = (err as { code?: string } | null)?.code;
  // Only messages written for people (our own checks) reach the shop.
  if (code && code !== "P0001") return fallback;
  // The database words the bill limit for any number; one bill is singular.
  const text = raw.replace(/\bmake 1 bills\b/, "make 1 bill");
  return text && text.length <= 220 ? text : fallback;
}
