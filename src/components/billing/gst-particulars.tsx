import React from "react";
import { taxSummary, type TaxedLine } from "@/lib/gst/summary";

const amount = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * The part of a GST invoice the law asks for besides the item lines: tax by HSN code
 * and rate, the supplier's state, the place of supply and reverse charge.
 */
export function GstParticulars({
  lines,
  interState,
  supplierState,
  placeOfSupply,
  againstInvoice,
  narrow = false,
}: {
  lines: TaxedLine[];
  interState: boolean;
  supplierState?: string | null;
  placeOfSupply?: string | null;
  /** The bill a credit note corrects. */
  againstInvoice?: string | null;
  /** Receipt paper: one short line for each rate. */
  narrow?: boolean;
}) {
  const { rows, total } = taxSummary(lines);
  const facts = [
    againstInvoice ? `Against invoice: ${againstInvoice}` : null,
    supplierState ? `Supplier state: ${supplierState}` : null,
    placeOfSupply ? `Place of supply: ${placeOfSupply}` : null,
    "Tax payable on reverse charge: No",
  ].filter(Boolean) as string[];
  const cell = "border border-slate-400 px-1.5 py-0.5 text-right font-mono";
  const head = "border border-slate-400 px-1.5 py-0.5 text-center font-bold";
  const tax = (row: { cgst: number; sgst: number; igst: number }) => row.cgst + row.sgst + row.igst;

  return (
    <div className="space-y-1 text-[10px] leading-snug text-slate-900">
      {narrow ? (
        <div className="space-y-0.5 border-t border-dashed border-slate-400 pt-1 font-mono text-[9px]">
          <p className="font-bold">Tax summary (HSN)</p>
          {rows.map((r) => (
            <p key={`${r.hsn}-${r.rate}`}>
              {r.hsn} on ₹{amount(r.taxable)}:{" "}
              {interState
                ? `IGST ${r.rate}% ₹${amount(r.igst)}`
                : `CGST ${r.rate / 2}% ₹${amount(r.cgst)}, SGST ${r.rate / 2}% ₹${amount(r.sgst)}`}
            </p>
          ))}
        </div>
      ) : (
        <table className="w-full border-collapse text-[10px]">
          <thead>
            <tr>
              <th className={head}>HSN/SAC</th>
              <th className={head}>Taxable value</th>
              {interState ? (
                <>
                  <th className={head}>IGST rate</th>
                  <th className={head}>IGST amount</th>
                </>
              ) : (
                <>
                  <th className={head}>CGST rate</th>
                  <th className={head}>CGST amount</th>
                  <th className={head}>SGST rate</th>
                  <th className={head}>SGST amount</th>
                </>
              )}
              <th className={head}>Total tax</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.hsn}-${r.rate}`}>
                <td className={`${cell} !text-left`}>{r.hsn}</td>
                <td className={cell}>{amount(r.taxable)}</td>
                {interState ? (
                  <>
                    <td className={cell}>{r.rate}%</td>
                    <td className={cell}>{amount(r.igst)}</td>
                  </>
                ) : (
                  <>
                    <td className={cell}>{r.rate / 2}%</td>
                    <td className={cell}>{amount(r.cgst)}</td>
                    <td className={cell}>{r.rate / 2}%</td>
                    <td className={cell}>{amount(r.sgst)}</td>
                  </>
                )}
                <td className={cell}>{amount(tax(r))}</td>
              </tr>
            ))}
            <tr className="font-bold">
              <td className={`${cell} !text-left`}>Total</td>
              <td className={cell}>{amount(total.taxable)}</td>
              {interState ? (
                <>
                  <td className={cell} />
                  <td className={cell}>{amount(total.igst)}</td>
                </>
              ) : (
                <>
                  <td className={cell} />
                  <td className={cell}>{amount(total.cgst)}</td>
                  <td className={cell} />
                  <td className={cell}>{amount(total.sgst)}</td>
                </>
              )}
              <td className={cell}>{amount(tax(total))}</td>
            </tr>
          </tbody>
        </table>
      )}
      <p className="flex flex-wrap gap-x-3 font-semibold">
        {facts.map((fact) => (
          <span key={fact}>{fact}</span>
        ))}
      </p>
    </div>
  );
}
