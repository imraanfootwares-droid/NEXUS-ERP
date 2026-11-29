"use client";

import React from "react";
import { Check } from "lucide-react";
import { CATALOGUE_PRICE_KINDS, CATALOGUE_PRICE_LABEL, cleanPriceKinds, type CataloguePriceKind } from "@/lib/catalog/prices";

/** Choose any prices for a catalogue, or none for photos and descriptions only. */
export function PricePicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: CataloguePriceKind[];
  onChange: (next: CataloguePriceKind[]) => void;
}) {
  const chip = (text: string, on: boolean, click: () => void) => (
    <button
      key={text}
      type="button"
      aria-pressed={on}
      onClick={click}
      className={`inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
        on ? "border-[#171717] bg-[#171717] text-white" : "border-[#e5e5e7] bg-white text-[#27272a] hover:bg-[#fafafa]"
      }`}
    >
      {on ? <Check className="h-3.5 w-3.5" /> : null}
      {text}
    </button>
  );

  return (
    <div role="group" aria-label={label}>
      <p className="mb-1.5 text-xs font-medium text-[#27272a]">{label}</p>
      <div className="flex flex-wrap gap-1.5">
        {CATALOGUE_PRICE_KINDS.map((kind) =>
          chip(CATALOGUE_PRICE_LABEL[kind], value.includes(kind), () =>
            onChange(
              cleanPriceKinds(value.includes(kind) ? value.filter((k) => k !== kind) : [...value, kind])
            )
          )
        )}
        {chip("No prices", value.length === 0, () => onChange([]))}
      </div>
      {value.length === 0 ? (
        <p className="mt-1.5 text-[11.5px] text-[#77777d]">Only photos, names and descriptions are shown.</p>
      ) : null}
      {value.includes("cost") ? (
        <p className="mt-1.5 text-[11.5px] font-medium text-[#b45309]">
          Cost is what you pay for each product. Everyone who gets this catalogue will see it.
        </p>
      ) : null}
    </div>
  );
}
