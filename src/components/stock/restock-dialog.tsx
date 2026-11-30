"use client";

import React, { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { restockAction } from "@/actions/inventory";
import { Button, Dialog, Input, Label, Select } from "@/components/ui/primitives";
import { unitWords } from "@/lib/catalog/units";

export interface RestockVariant {
  variant_id: string;
  sku: string;
  attributes: Record<string, string>;
  branch_id: string | null;
  quantity: string | null;
  low_stock_threshold: string;
}

/**
 * Quick restock: every size / colour of one product with what is left, and a box for how
 * many came in. Saves them together.
 */
export function RestockDialog({
  open,
  onClose,
  productName,
  uom,
  variants,
  branches,
  initialBranchId,
}: {
  open: boolean;
  onClose: () => void;
  productName: string;
  uom: string;
  variants: RestockVariant[];
  branches: Array<{ id: string; name: string }>;
  initialBranchId?: string;
}) {
  const router = useRouter();
  const words = unitWords(uom);
  const [branchId, setBranchId] = useState(initialBranchId || branches[0]?.id || "");
  const [qty, setQty] = useState<Record<string, string>>({});
  const [fillAll, setFillAll] = useState("");
  const [saving, setSaving] = useState(false);

  // One line per size / colour, with the stock in the chosen branch.
  const lines = useMemo(() => {
    const byVariant = new Map<string, { v: RestockVariant; left: number }>();
    for (const v of variants) {
      const entry = byVariant.get(v.variant_id) ?? { v, left: 0 };
      if (v.branch_id === branchId) entry.left += Number(v.quantity ?? 0);
      byVariant.set(v.variant_id, entry);
    }
    return [...byVariant.values()].sort((a, b) => a.v.sku.localeCompare(b.v.sku, undefined, { numeric: true }));
  }, [variants, branchId]);

  const label = (v: RestockVariant) => Object.values(v.attributes ?? {}).filter(Boolean).join(" · ") || v.sku;
  const clean = (raw: string) => {
    const [whole, ...rest] = raw.replace(/[^\d.]/g, "").split(".");
    return rest.length ? `${whole}.${rest.join("").slice(0, 3)}` : whole;
  };
  const total = Object.values(qty).reduce((s, q) => s + (Number(q) || 0), 0);

  return (
    <Dialog open={open} onClose={onClose} title={`Restock — ${productName}`} subtitle={`Type how many ${words.many} came in for each item.`} maxWidth="max-w-xl">
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <Label>Branch</Label>
            <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label>Same number for every item</Label>
            <div className="flex gap-2">
              <Input inputMode="decimal" value={fillAll} placeholder="e.g. 12" onChange={(e) => setFillAll(clean(e.target.value))} />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!fillAll}
                onClick={() => setQty(Object.fromEntries(lines.map(({ v }) => [v.variant_id, fillAll])))}
              >
                Fill
              </Button>
            </div>
          </div>
        </div>

        <div className="max-h-[50dvh] overflow-auto rounded-xl border border-[#ececee]">
          <table className="w-full text-left text-[12.5px]">
            <thead className="sticky top-0 bg-[#fafafa] text-[11px] uppercase tracking-wide text-[#77777d]">
              <tr>
                <th className="px-3 py-2">Item</th>
                <th className="px-3 py-2 text-right">Left</th>
                <th className="px-3 py-2 text-right">Add</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f1f1f2]">
              {lines.map(({ v, left }) => {
                const low = left <= Number(v.low_stock_threshold || 0);
                return (
                  <tr key={v.variant_id}>
                    <td className="px-3 py-2 font-medium text-[#171717]">{label(v)}</td>
                    <td className={`px-3 py-2 text-right font-mono ${left <= 0 ? "text-rose-700" : low ? "text-amber-700" : "text-[#3f3f46]"}`}>
                      {left.toLocaleString("en-IN")}
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <Input
                        aria-label={`${label(v)} ${words.many} to add`}
                        inputMode="decimal"
                        className="ml-auto w-24 text-right"
                        value={qty[v.variant_id] ?? ""}
                        placeholder="0"
                        onChange={(e) => setQty((prev) => ({ ...prev, [v.variant_id]: clean(e.target.value) }))}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[12.5px] text-[#55555b]">
            Adding <strong className="text-[#171717]">{total.toLocaleString("en-IN")}</strong> {words.many}
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={saving || total <= 0}
              onClick={async () => {
                setSaving(true);
                try {
                  const res = await restockAction({
                    branchId,
                    lines: Object.entries(qty).map(([variantId, q]) => ({ variantId, qty: Number(q) || 0 })),
                  });
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  toast.success(`Added ${res.added.toLocaleString("en-IN")} ${words.many} to ${productName}.`);
                  setQty({});
                  onClose();
                  router.refresh();
                } finally {
                  setSaving(false);
                }
              }}
            >
              {saving ? "Saving…" : "Add to stock"}
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
