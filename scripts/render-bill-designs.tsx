/**
 * Renders every bill design with demanding sample bills to HTML files, so printing
 * can be checked on every paper size (see scripts/print-bill-designs.cjs).
 *
 *   npx tsx scripts/render-bill-designs.tsx <output folder>
 */
import fs from "fs";
import path from "path";
import React from "react";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { renderToStaticMarkup } from "react-dom/server";
import { InvoiceRenderer, type InvoicePreviewData } from "@/components/billing/invoice-renderer";
import { calculateInvoiceGst } from "@/lib/gst/calculator";
import type { BillDesignStyle, BillTemplateConfig } from "@/types/database";

const GST: BillDesignStyle[] = ["gst_classic_grid", "gst_executive_band", "gst_sidebar_accent", "gst_royal_frame", "gst_compact_split"];
const NORMAL: BillDesignStyle[] = ["normal_clean", "normal_banner", "normal_boutique", "normal_cash_memo", "normal_counter"];

function sample(kind: "gst" | "normal", count: number, status = "partial"): InvoicePreviewData {
  const names = [
    "Leather Formal Shoe (Black / 8)",
    "Comfort Slipper with Extra Soft Memory Foam Sole - Navy Blue (10)",
    "Kids School Shoe (4)",
    "Sports Running Shoe (9)",
  ];
  const calc = calculateInvoiceGst({
    invoice_type: kind === "gst" ? "sale" : "estimate_bill_of_supply",
    tax_mode: kind === "gst" ? "inclusive" : "none",
    branch_state_code: "33",
    place_of_supply_state_code: "33",
    bill_discount_type: "percent",
    bill_discount_value: 7,
    items: Array.from({ length: count }, (_, i) => ({
      product_name: names[i % names.length],
      hsn_code: "64039990",
      qty: (i % 3) + 1,
      unit_price: [1299.5, 449, 899, 2149][i % 4],
      // Mixed rates: the dearer shoes are above Rs 2,500 a pair.
      fallback_gst_rate: i % 4 === 3 ? 18 : 5,
    })),
  });
  const credit = 100;
  const paid = Math.floor(calc.grand_total / 2);
  return {
    invoiceNumber: "CHN1/26-27/0042",
    invoiceType: kind === "gst" ? "sale" : "estimate_bill_of_supply",
    dateStr: "28-11-2026",
    sellerName: "Sri Lakshmi Footwear & Leather Works",
    sellerAddress: "34/1, Ethiraj Garden Street, Pattalam, Chennai, Tamil Nadu 600012",
    sellerPhone: "+91 98765 43210",
    sellerEmail: "billing@example.test",
    sellerGstin: "33AAAAA0000A1Z5",
    bankDetails: { account_holder: "Sri Lakshmi Footwear", bank_name: "State Bank of India", account_number: "00000012345678", ifsc_code: "SBIN0000001", upi_id: "shop@upi" },
    branchName: "Main Branch",
    customerName: "Ganesh Traders and General Merchants",
    customerPhone: "90000 11111",
    customerGstin: kind === "gst" ? "33BBBBB0000B1Z5" : null,
    customerAddress: "12 Market Road, Madurai, Tamil Nadu",
    placeOfSupply: "Tamil Nadu (33)",
    subtotal: calc.subtotal,
    discountAmount: calc.discount_amount,
    taxableAmount: calc.taxable_amount,
    cgstAmount: calc.cgst_amount,
    sgstAmount: calc.sgst_amount,
    igstAmount: calc.igst_amount,
    roundOff: calc.round_off,
    grandTotal: calc.grand_total,
    paidAmount: paid,
    dueAmount: Math.max(0, calc.grand_total - paid - credit),
    creditRedeemed: credit,
    status,
    items: calc.items.map((it) => ({ ...it, unit: "PAIR" })),
    supplierStateCode: "33",
  };
}

async function main() {
  const out = path.resolve(process.argv[2] ?? "print-check");
  fs.mkdirSync(out, { recursive: true });
  const cssPath = path.resolve("src/app/globals.css");
  const css = (await postcss([tailwind()]).process(fs.readFileSync(cssPath, "utf8"), { from: cssPath })).css;

  const jobs: Array<{ name: string; format: "a4" | "a5" | "thermal_80mm" | "thermal_58mm"; style: BillDesignStyle; kind: "gst" | "normal"; count: number; status?: string }> = [];
  for (const style of [...GST, ...NORMAL]) {
    const kind = GST.includes(style) ? "gst" : "normal";
    jobs.push({ name: `a4-${style}`, format: "a4", style, kind, count: 4 });
    jobs.push({ name: `a4long-${style}`, format: "a4", style, kind, count: 45 });
    jobs.push({ name: `a5-${style}`, format: "a5", style, kind, count: 4 });
  }
  for (const format of ["thermal_80mm", "thermal_58mm"] as const) {
    jobs.push({ name: `${format}-gst`, format, style: "gst_executive_band", kind: "gst", count: 4 });
    jobs.push({ name: `${format}-normal`, format, style: "normal_counter", kind: "normal", count: 4 });
    jobs.push({ name: `${format}-long`, format, style: "gst_classic_grid", kind: "gst", count: 45 });
  }
  jobs.push({ name: "a4-cancelled", format: "a4", style: "gst_classic_grid", kind: "gst", count: 2, status: "cancelled" });

  for (const job of jobs) {
    const config = {
      bill_category: job.kind,
      design_style: job.style,
      show_gst_summary: job.kind === "gst",
      show_hsn: true,
      show_logo: false,
      show_upi_qr: true,
      show_bank_details: true,
      show_ship_to: true,
      accent_color: "#1d528a",
      terms: "Goods once sold can be exchanged within 7 days with this bill.",
      footer_note: "Thank you! Visit again.",
    } as BillTemplateConfig;
    const body = renderToStaticMarkup(<InvoiceRenderer format={job.format} config={config} data={sample(job.kind, job.count, job.status)} />);
    fs.writeFileSync(path.join(out, `${job.name}.html`), `<!doctype html><meta charset="utf-8"><style>${css}</style><body class="spark-ui"><main>${body}</main></body>`);
  }
  console.log(`${jobs.length} bills written to ${out}`);
}

void main();
