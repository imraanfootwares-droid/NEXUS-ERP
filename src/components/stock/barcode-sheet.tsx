"use client";

import React, { useEffect, useRef, useState } from "react";
import JsBarcode from "jsbarcode";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/primitives";

export interface BarcodeLabelItem {
  sku: string;
  barcode: string;
  productName: string;
  modelCode: string;
  attributes: Record<string, string>;
  mrp: number;
  uom: string;
}

function SingleBarcodeSvg({ value }: { value: string }) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  useEffect(() => {
    if (svgRef.current && value) {
      try {
        JsBarcode(svgRef.current, value, {
          format: "CODE128",
          width: 1.4,
          height: 32,
          displayValue: true,
          fontSize: 10,
          margin: 2,
        });
      } catch {
        // ignore invalid characters
      }
    }
  }, [value]);
  return <svg ref={svgRef} className="max-w-full" />;
}

/** Printable Legal Metrology Shoe-Box / Product Sticker Sheet */
/** Labels on screen and in one print job; every product is reachable with Previous / Next. */
const LABELS_PER_SET = 300;

export function BarcodeLabelSheet({
  items,
  manufacturerInfo,
  customerCare,
  mfgMonthYear,
}: {
  items: BarcodeLabelItem[];
  manufacturerInfo: string;
  customerCare: string;
  mfgMonthYear: string;
}) {
  const [chosen, setSheet] = useState(0);
  const sheets = Math.max(1, Math.ceil(items.length / LABELS_PER_SET));
  const sheet = Math.min(chosen, sheets - 1);
  return (
    <div className="print-doc space-y-4">
      <div className="no-print flex justify-between items-center">
        <p className="text-xs text-slate-600">
          Legal Metrology Ready Labels ({items.length} labels) — MRP incl. of all taxes, Mfg Date &amp; Net Qty
        </p>
        {sheets > 1 && (
          <div className="flex items-center gap-2 text-xs">
            <Button size="sm" variant="outline" disabled={sheet === 0} onClick={() => setSheet(sheet - 1)}>Previous</Button>
            <span>
              Set {sheet + 1} of {sheets}
            </span>
            <Button size="sm" variant="outline" disabled={sheet >= sheets - 1} onClick={() => setSheet(sheet + 1)}>Next</Button>
          </div>
        )}
        <Button size="sm" onClick={() => window.print()}>
          <Printer className="h-4 w-4" /> Print Sticker Sheet
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 print:grid-cols-3">
        {items.slice(sheet * LABELS_PER_SET, (sheet + 1) * LABELS_PER_SET).map((it, idx) => (
          <div
            key={`${it.sku}-${idx}`}
            className="border border-slate-300 rounded-lg p-3 bg-white text-[10px] leading-tight space-y-1 break-inside-avoid"
          >
            <div className="flex justify-between font-bold text-xs text-slate-900">
              <span>{it.modelCode}</span>
              <span>MRP ₹{it.mrp.toLocaleString("en-IN")}</span>
            </div>
            <p className="font-semibold text-slate-800 truncate">{it.productName}</p>
            <p className="text-slate-600">
              {Object.entries(it.attributes)
                .map(([k, v]) => `${k}: ${v}`)
                .join(" • ")}{" "}
              | Net Qty: 1 {it.uom}
            </p>
            <p className="text-[9px] text-slate-500">
              (Incl. of all taxes) • Mfg: {mfgMonthYear}
            </p>
            {manufacturerInfo && (
              <p className="text-[9px] text-slate-500 line-clamp-2">Mfd by: {manufacturerInfo}</p>
            )}
            {customerCare && (
              <p className="text-[9px] text-slate-500">Care: {customerCare}</p>
            )}
            <div className="pt-1 flex justify-center">
              <SingleBarcodeSvg value={it.barcode || it.sku} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
