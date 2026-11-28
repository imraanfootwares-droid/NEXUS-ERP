"use client";

import React, { useState } from "react";
import { Minus, Package, Plus, Trash2 } from "lucide-react";
import { cn } from "@/components/ui/primitives";
import type { CalcInvoiceOutput, CalcLineOutput } from "@/lib/gst/calculator";
import type { SupplyType } from "@/types/database";

export const money = (n: number) =>
  `₹${n.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;

/** Quantity control: minus, an editable number, plus. Going below 1 removes the item. */
export function QtyStepper({
  value,
  max,
  label,
  onChange,
  size = "md",
}: {
  value: number;
  max?: number;
  label: string;
  onChange: (qty: number) => void;
  size?: "sm" | "md";
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const atMax = max !== undefined && value >= max;

  const commit = () => {
    if (draft === null) return;
    const parsed = Math.floor(Number(draft));
    setDraft(null);
    if (!Number.isFinite(parsed) || draft.trim() === "") return;
    onChange(Math.max(0, parsed));
  };

  return (
    <span className="pos-stepper" data-size={size} role="group" aria-label={`Quantity of ${label}`}>
      <button
        type="button"
        data-remove={value <= 1 || undefined}
        aria-label={value <= 1 ? `Remove ${label}` : `Decrease ${label}`}
        title={value <= 1 ? "Remove from bill" : "Decrease"}
        onClick={() => onChange(value - 1)}
      >
        {value <= 1 ? <Trash2 aria-hidden="true" /> : <Minus aria-hidden="true" />}
      </button>
      <input
        type="text"
        inputMode="numeric"
        aria-label={`Quantity of ${label}`}
        value={draft ?? String(value)}
        placeholder="Qty"
        style={{ width: size === "sm" ? 48 : 62 }}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "");
          setDraft(digits);
          if (digits !== "") {
            const parsed = Math.floor(Number(digits));
            if (Number.isFinite(parsed) && parsed > 0) {
              onChange(parsed);
            }
          }
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
      />
      <button
        type="button"
        disabled={atMax}
        aria-label={`Increase ${label}`}
        title={atMax ? `Only ${max} in stock` : "Increase"}
        onClick={() => onChange(value + 1)}
      >
        <Plus aria-hidden="true" />
      </button>
    </span>
  );
}

function StockLevel({ left, total }: { left: number; total: number }) {
  const ratio = total > 0 ? left / Math.max(total, 10) : 0;
  const filled = left <= 0 ? 0 : Math.max(1, Math.ceil(ratio * 5));
  const tone = left <= 0 ? "out" : left <= 5 ? "low" : "ok";
  return (
    <span className="pos-stock" data-tone={tone}>
      <span className="pos-stock-bars" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <i key={i} data-on={i < filled || undefined} />
        ))}
      </span>
      <span>{left <= 0 ? "No stock" : `${left} left`}</span>
    </span>
  );
}

export function PosProductCard({
  name,
  attributes,
  sku,
  price,
  stock,
  trackStock,
  qty,
  limit,
  thumb,
  onAdd,
  onSetQty,
}: {
  name: string;
  attributes: string[];
  sku: string;
  price: number;
  stock: number;
  trackStock: boolean;
  qty: number;
  limit?: number;
  thumb?: string | null;
  onAdd: () => void;
  onSetQty: (qty: number) => void;
}) {
  const fullLabel = [name, ...attributes].join(" ");
  const unavailable = limit !== undefined && limit <= 0 && qty === 0;
  const atLimit = limit !== undefined && qty >= limit;

  return (
    <article className={cn("pos-card ui-tray")} data-selected={qty > 0 || undefined} data-unavailable={unavailable || undefined}>
      <button
        type="button"
        className="pos-card-hit"
        disabled={unavailable || atLimit}
        aria-label={unavailable ? `${fullLabel} is out of stock` : `Add ${fullLabel} to bill`}
        onClick={onAdd}
      />
      <div className="pos-card-body ui-surface">
        <span className="pos-thumb">
          {thumb ? <img src={thumb} alt="" /> : <Package aria-hidden="true" />}
          {qty > 0 ? (
            <span key={qty} className="pos-count" aria-hidden="true">
              {qty}
            </span>
          ) : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className="pos-card-name" title={name}>{name}</span>
          <span className="pos-card-attrs">
            {attributes.map((a) => (
              <span key={a}>{a}</span>
            ))}
          </span>
          <span className="pos-card-foot">
            <b>{money(price)}</b>
            <small title={sku}>{sku}</small>
          </span>
        </span>
      </div>
      <div className="pos-card-actions">
        {trackStock ? <StockLevel left={stock - qty} total={stock} /> : <span />}
        {qty > 0 ? (
          <span className="pos-card-control">
            <QtyStepper value={qty} max={limit} label={fullLabel} onChange={onSetQty} size="sm" />
          </span>
        ) : (
          <span className="pos-add" aria-hidden="true">
            <Plus />
            {unavailable ? "Sold out" : "Add"}
          </span>
        )}
      </div>
    </article>
  );
}

/**
 * A money or percentage box. While it is being typed in it keeps the typed text,
 * so "12." and "0.50" can be entered; afterwards it shows the value actually used.
 */
export function DecimalInput({
  value,
  onValue,
  blankWhenZero = false,
  ...props
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> & {
  value: number;
  onValue: (value: number) => void;
  blankWhenZero?: boolean;
}) {
  const [typed, setTyped] = React.useState<string | null>(null);
  return (
    <input
      {...props}
      type="text"
      inputMode="decimal"
      value={typed ?? (blankWhenZero && !value ? "" : String(value))}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => {
        const cleaned = e.target.value.replace(/[^0-9.]/g, "").replace(/^([^.]*\.[^.]{0,2}).*$/, "$1");
        setTyped(cleaned);
        const parsed = Number(cleaned);
        onValue(Number.isFinite(parsed) ? Math.max(0, parsed) : 0);
      }}
      onBlur={() => setTyped(null)}
    />
  );
}

/** The tax on one item, as it will appear on the bill. */
export function LineGst({ line, supply }: { line: CalcLineOutput; supply: SupplyType }) {
  if (line.gst_rate <= 0) return null;
  return (
    <p className="mt-0.5 text-[11.5px] font-medium text-[#3f3f46]">
      {supply === "inter_state"
        ? `IGST ${line.gst_rate}% ${money(line.igst)}`
        : `CGST ${line.gst_rate / 2}% ${money(line.cgst)} · SGST ${line.gst_rate / 2}% ${money(line.sgst)}`}
    </p>
  );
}

/**
 * The tax boxes of one item. CGST and SGST are equal by law, so typing in either
 * sets both; for another state the single IGST box is shown.
 */
export function GstRateBoxes({
  name,
  rate,
  supply,
  onRate,
}: {
  name: string;
  rate: number;
  supply: SupplyType;
  onRate: (gstRate: number) => void;
}) {
  const boxes = supply === "inter_state" ? [["IGST", 1] as const] : [["CGST", 2] as const, ["SGST", 2] as const];
  return (
    <>
      {boxes.map(([label, share]) => (
        <label key={label} className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-[#55555b]" title={`Change the ${label} percentage`}>
          <span className="text-[10px] text-[#77777d]">{label}</span>
          <DecimalInput
            aria-label={`${label} percentage for ${name}`}
            value={rate / share}
            onValue={(typed) => onRate(Math.min(40, typed * share))}
            className="h-6 w-9 bg-transparent text-right font-mono text-xs font-semibold text-[#171717] focus:outline-none"
          />
          <span className="text-[10px] text-[#77777d]">%</span>
        </label>
      ))}
    </>
  );
}

/**
 * Taxable value and CGST + SGST (same state) or IGST (other state), always in view
 * while billing. The type of tax and the rate for every item can be changed here.
 */
export function GstSplit({
  calc,
  shopState,
  buyerState,
  states,
  onBuyerState,
  onRateForAll,
}: {
  calc: CalcInvoiceOutput;
  shopState: string;
  buyerState: string;
  states: Record<string, string>;
  onBuyerState: (code: string) => void;
  onRateForAll: (gstRate: number) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const inter = calc.supply_type === "inter_state";
  const rates = [...new Set(calc.items.map((item) => item.gst_rate))];
  // Empty when the items have different rates.
  const shared = rates.length === 1 ? rates[0] : null;
  const parts: Array<{ label: string; share: number; amount: number }> = inter
    ? [{ label: "IGST", share: 1, amount: calc.igst_amount }]
    : [
        { label: "CGST", share: 2, amount: calc.cgst_amount },
        { label: "SGST", share: 2, amount: calc.sgst_amount },
      ];
  const tab = (active: boolean) =>
    `cursor-pointer rounded-[5px] px-2 py-1 text-[11px] font-semibold ${active ? "bg-white text-[#171717]" : "text-white/70 hover:text-white"}`;
  return (
    <div aria-label="GST on this bill" role="group" className="mb-2 space-y-2 border-b border-white/15 pb-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex gap-0.5 rounded-md bg-white/10 p-0.5">
          <button
            type="button"
            aria-pressed={!inter && !choosing}
            className={tab(!inter && !choosing)}
            title="Buyer is in your state"
            onClick={() => {
              setChoosing(false);
              onBuyerState(shopState);
            }}
          >
            CGST + SGST
          </button>
          <button
            type="button"
            aria-pressed={inter || choosing}
            className={tab(inter || choosing)}
            title="Buyer is in another state"
            onClick={() => setChoosing(!inter)}
          >
            IGST
          </button>
        </div>
        {inter || choosing ? (
          <select
            aria-label="Buyer's state for IGST"
            value={inter ? buyerState : ""}
            onChange={(e) => {
              setChoosing(false);
              onBuyerState(e.target.value);
            }}
            className="min-w-0 flex-1 cursor-pointer rounded-md bg-white px-2 py-1 text-[11.5px] font-medium text-[#171717]"
          >
            {inter ? null : <option value="">Choose the buyer&apos;s state</option>}
            {Object.entries(states)
              .filter(([code]) => code !== shopState)
              .map(([code, name]) => (
                <option key={code} value={code}>
                  {code} — {name}
                </option>
              ))}
          </select>
        ) : null}
      </div>
      <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
        <div>
          <p className="text-[10.5px] font-semibold text-white/65">Taxable</p>
          <p className="mt-0.5 font-mono text-[14px] font-semibold leading-6">{money(calc.taxable_amount)}</p>
        </div>
        {parts.map(({ label, share, amount }) => (
          <div key={label}>
            <label className="flex items-center gap-1 text-[10.5px] font-semibold text-white/65">
              {label}
              <DecimalInput
                aria-label={`${label} percentage for every item`}
                title={`Set the ${label} percentage for every item`}
                value={shared === null ? 0 : shared / share}
                blankWhenZero={shared === null}
                placeholder="mixed"
                onValue={(typed) => onRateForAll(Math.min(40, typed * share))}
                className="w-11 rounded border border-white/25 bg-transparent px-1 text-right font-mono text-[11px] text-white placeholder:text-white/50 focus:border-white focus:outline-none"
              />
              %
            </label>
            <p className="mt-0.5 font-mono text-[14px] font-semibold leading-6">{money(amount)}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
