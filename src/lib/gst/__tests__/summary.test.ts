import { describe, expect, it } from "vitest";
import { calculateInvoiceGst } from "../calculator";
import { sharedRate, stateLabel, taxSummary } from "../summary";

const bill = (placeOfSupply: string, mode: "inclusive" | "exclusive", prices: Array<[number, number, string]>) =>
  calculateInvoiceGst({
    invoice_type: "sale",
    tax_mode: mode,
    branch_state_code: "33",
    place_of_supply_state_code: placeOfSupply,
    items: prices.map(([price, rate, hsn], i) => ({
      product_name: `Item ${i}`,
      hsn_code: hsn,
      qty: 1,
      unit_price: price,
      fallback_gst_rate: rate,
    })),
  });

describe("GST invoice particulars", () => {
  it("keeps CGST and SGST exactly equal on every line, whatever the price", () => {
    for (const mode of ["inclusive", "exclusive"] as const) {
      for (let price = 1; price <= 1500; price += 7.35) {
        const calc = bill("33", mode, [[Number(price.toFixed(2)), 5, "6402"], [Number((price * 3).toFixed(2)), 18, "6403"]]);
        for (const line of calc.items) {
          expect(line.cgst, `${mode} ${line.unit_price}`).toBe(line.sgst);
          expect(line.igst).toBe(0);
          expect(Math.round((line.taxable_value + line.cgst + line.sgst) * 100)).toBe(Math.round(line.line_total * 100));
          if (mode === "inclusive") expect(line.line_total).toBe(line.unit_price);
          // Never more than a paisa from the exact tax.
          expect(Math.abs(line.cgst + line.sgst - (line.taxable_value * line.gst_rate) / 100)).toBeLessThanOrEqual(0.0151);
        }
        expect(calc.cgst_amount).toBe(calc.sgst_amount);
      }
    }
  });

  it("charges IGST alone to another state", () => {
    const calc = bill("29", "inclusive", [[250, 5, "6402"]]);
    expect(calc.items[0]).toMatchObject({ cgst: 0, sgst: 0, igst: 11.9, taxable_value: 238.1 });
  });

  it("totals tax by HSN code and rate, matching the bill to the paisa", () => {
    const calc = bill("33", "inclusive", [[250, 5, "6402"], [333.33, 5, "6402"], [3000, 18, "6403"]]);
    const summary = taxSummary(calc.items);
    expect(summary.rows.map((r) => [r.hsn, r.rate])).toEqual([["6402", 5], ["6403", 18]]);
    expect(summary.total).toEqual({
      taxable: calc.taxable_amount,
      cgst: calc.cgst_amount,
      sgst: calc.sgst_amount,
      igst: 0,
    });
  });

  it("names a rate only when the whole bill shares it, and reads the state from a GST number", () => {
    expect(sharedRate([{ gst_rate: 5 }, { gst_rate: 5 }], 2)).toBe("2.5%");
    expect(sharedRate([{ gst_rate: 5 }, { gst_rate: 18 }], 2)).toBe("");
    expect(stateLabel("33ABCDE1234F1Z5", { "33": "Tamil Nadu" })).toBe("Tamil Nadu (33)");
    expect(stateLabel("", { "33": "Tamil Nadu" })).toBeNull();
  });
});
