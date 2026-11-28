import { describe, expect, it } from "vitest";
import { billErrorMessage, calculateReplacement, lineDiscountsWithoutBillDiscount } from "@/lib/billing/bill-math";
import { reconcilePayments } from "@/lib/billing/revisions";
import { calculateInvoiceGst, type CalcInvoiceInput } from "@/lib/gst/calculator";

/** Repeatable random numbers, so a failure can be reproduced. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

function randomBill(next: () => number): CalcInvoiceInput {
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  const discountType = [null, "percent", "flat"][int(0, 2)] as "percent" | "flat" | null;
  return {
    invoice_type: next() < 0.2 ? "estimate_bill_of_supply" : "sale",
    tax_mode: next() < 0.6 ? "inclusive" : "exclusive",
    branch_state_code: "33",
    place_of_supply_state_code: next() < 0.3 ? "27" : "33",
    bill_discount_type: discountType,
    bill_discount_value: discountType === "percent" ? int(1, 40) : discountType === "flat" ? int(1, 150) : 0,
    items: Array.from({ length: int(1, 12) }, (_, i) => {
      const price = next() < 0.5 ? int(50, 4000) : int(5000, 400000) / 100;
      const qty = int(1, 9);
      return {
        variant_id: `v${i}`,
        product_name: `Item ${i}`,
        qty,
        unit_price: price,
        line_discount_amount: next() < 0.3 ? int(1, Math.max(1, Math.floor((price * qty) / 4))) : 0,
        fallback_gst_rate: [0, 5, 12, 18, 28][int(0, 4)],
      };
    }),
  };
}

const paise = (n: number) => Math.round(n * 100);

describe("bill totals", () => {
  it("always add up, for thousands of different bills", () => {
    const next = random(7);
    for (let n = 0; n < 3000; n++) {
      const bill = randomBill(next);
      const out = calculateInvoiceGst(bill);
      const lines = out.items.reduce((s, i) => s + paise(i.line_total), 0);
      const taxable = out.items.reduce((s, i) => s + paise(i.taxable_value), 0);
      const tax = out.items.reduce((s, i) => s + paise(i.cgst) + paise(i.sgst) + paise(i.igst), 0);
      expect(taxable + tax).toBe(lines);
      expect(paise(out.taxable_amount)).toBe(taxable);
      expect(paise(out.cgst_amount) + paise(out.sgst_amount) + paise(out.igst_amount)).toBe(tax);
      expect(lines + paise(out.round_off)).toBe(paise(out.grand_total));
      expect(Math.abs(paise(out.round_off))).toBeLessThanOrEqual(50);
      expect(paise(out.grand_total) % 100).toBe(0);
      if (out.supply_type === "inter_state") expect(out.cgst_amount + out.sgst_amount).toBe(0);
      else expect(out.igst_amount).toBe(0);
    }
  });

  it("stay the same when a saved bill is opened and saved again", () => {
    const next = random(11);
    for (let n = 0; n < 3000; n++) {
      const bill = randomBill(next);
      const first = calculateInvoiceGst(bill);
      let again = first;
      // Opening and saving repeatedly must not move a single paisa.
      for (let pass = 0; pass < 3; pass++) {
        const discounts = lineDiscountsWithoutBillDiscount(
          again.items,
          bill.bill_discount_type ?? null,
          bill.bill_discount_value ?? 0
        );
        again = calculateInvoiceGst({
          ...bill,
          items: bill.items.map((item, i) => ({ ...item, line_discount_amount: discounts[i] })),
        });
      }
      expect(again.grand_total, JSON.stringify(bill)).toBe(first.grand_total);
      expect(again.discount_amount, JSON.stringify(bill)).toBe(first.discount_amount);
      expect(again.items, JSON.stringify(bill)).toEqual(first.items);
    }
  });

  it("prices an exchanged item the way the original bill was priced", () => {
    const variant = { variant_id: "v", product_name: "Shoe", sku: "S", hsn_code: "6403", gst_rate: 5, selling_price: 1000, wholesale_price: 800 };
    const base = { qty: 1, variant, supplyType: "intra_state" as const };
    expect(calculateReplacement({ ...base, invoiceType: "sale", taxMode: "inclusive" })).toMatchObject({ grand_total: 1000, cgst_amount: 23.81 });
    expect(calculateReplacement({ ...base, invoiceType: "sale", taxMode: "exclusive" })).toMatchObject({ grand_total: 1050, cgst_amount: 25 });
    expect(calculateReplacement({ ...base, invoiceType: "estimate_bill_of_supply", taxMode: "inclusive" })).toMatchObject({ grand_total: 1000, cgst_amount: 0 });
    expect(calculateReplacement({ ...base, invoiceType: "sale", taxMode: "exclusive", wholesaleCustomer: true }).grand_total).toBe(840);
  });
});

describe("money already received on an edited bill", () => {
  const early = "2026-01-01T10:00:00.000Z";
  const later = "2026-02-01T10:00:00.000Z";

  it("keeps each payment on its own date", () => {
    const before = [
      { mode: "cash" as const, amount: 200, paid_at: early },
      { mode: "cash" as const, amount: 300, paid_at: later },
    ];
    expect(reconcilePayments(before, [{ mode: "cash", amount: 500 }])).toEqual(
      before.map((p) => ({ ...p, reference_no: null }))
    );
  });

  it("keeps the date when only the method is corrected", () => {
    expect(reconcilePayments([{ mode: "cash", amount: 500, paid_at: early }], [{ mode: "upi", amount: 500 }])).toEqual([
      { mode: "upi", amount: 500, reference_no: null, paid_at: early },
    ]);
  });

  it("dates only new money today and drops money taken back", () => {
    expect(reconcilePayments([{ mode: "cash", amount: 500, paid_at: early }], [{ mode: "cash", amount: 650 }])).toEqual([
      { mode: "cash", amount: 500, reference_no: null, paid_at: early },
      { mode: "cash", amount: 150, reference_no: null, paid_at: null },
    ]);
    expect(reconcilePayments([{ mode: "cash", amount: 500, paid_at: early }], [{ mode: "cash", amount: 100 }])).toEqual([
      { mode: "cash", amount: 100, reference_no: null, paid_at: early },
    ]);
  });
});

describe("billing errors", () => {
  it("explains running out of stock by product name", () => {
    const err = Object.assign(new Error("INSUFFICIENT_STOCK: variant 11111111-aaaa has 2.000, requested delta -3.000"), { code: "P0001" });
    expect(billErrorMessage(err, [{ variant_id: "11111111-aaaa", product_name: "Blue Slipper" }])).toContain(
      "Not enough stock for Blue Slipper: 2 in stock"
    );
  });

  it("never shows database internals", () => {
    const err = Object.assign(new Error('duplicate key value violates unique constraint "x"'), { code: "23505" });
    expect(billErrorMessage(err)).toBe("The bill could not be saved. Please try again.");
  });
});
