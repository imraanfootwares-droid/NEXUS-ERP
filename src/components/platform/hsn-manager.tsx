"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { upsertMasterHsnAction } from "@/actions/platform";
import { Paged } from "@/components/ui/pagination";
import { Button, Card, CardContent, CardHeader, Dialog, Form, Input, Label, Select } from "@/components/ui/primitives";
import type { HsnCodeRow } from "@/types/database";

export function HsnManager({ hsnCodes }: { hsnCodes: HsnCodeRow[] }) {
  const router = useRouter();
  const [hsnOpen, setHsnOpen] = useState(false);
  const [hCode, setHCode] = useState("");
  const [hDesc, setHDesc] = useState("");
  const [hCat, setHCat] = useState("Footwear");
  const [hRule, setHRule] = useState<"flat" | "price_threshold">("flat");
  const [hRate, setHRate] = useState(18);
  const [hThresh, setHThresh] = useState(2500);
  const [hBelow, setHBelow] = useState(5);
  const [hAbove, setHAbove] = useState(18);

  return (
    <div className="space-y-3">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Master HSN / SAC Directory</h3>
            <Button size="sm" onClick={() => setHsnOpen(true)}>
              <Plus className="h-4 w-4" /> Add HSN Code
            </Button>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="p-2.5">HSN/SAC</th>
                  <th className="p-2.5">Category</th>
                  <th className="p-2.5">Description</th>
                  <th className="p-2.5">GST Rule</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <Paged items={hsnCodes} size={12} asRow>{(pagedRows) => pagedRows.map((h) => (
                  <tr key={h.id}>
                    <td className="p-2.5 font-bold">{h.code}</td>
                    <td className="p-2.5">{h.category}</td>
                    <td className="p-2.5 text-slate-600">{h.description}</td>
                    <td className="p-2.5">
                      {h.rate_rule_type === "price_threshold"
                        ? `<= ₹${h.threshold_amount}: ${h.rate_below_threshold}% | > ₹${h.threshold_amount}: ${h.rate_above_threshold}%`
                        : `Flat ${h.default_gst_rate}%`}
                    </td>
                  </tr>
                ))}</Paged>
              </tbody>
            </table>
          </CardContent>
        </Card>

      <Dialog open={hsnOpen} onClose={() => setHsnOpen(false)} title="Add Master HSN / SAC Code">
        <Form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await upsertMasterHsnAction({
              code: hCode,
              description: hDesc,
              category: hCat,
              rateRuleType: hRule,
              thresholdAmount: hRule === "price_threshold" ? hThresh : null,
              rateBelow: hRule === "price_threshold" ? hBelow : null,
              rateAbove: hRule === "price_threshold" ? hAbove : null,
              defaultGstRate: hRate,
            });
              toast.success("HSN saved.");
              setHsnOpen(false);
              router.refresh();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Could not save the code.");
            }
          }}
          className="space-y-3"
        >
          <div className="grid grid-cols-2 gap-3">
            <div><Label>HSN Code</Label><Input value={hCode} onChange={(e) => setHCode(e.target.value)} required /></div>
            <div><Label>Category</Label><Input value={hCat} onChange={(e) => setHCat(e.target.value)} required /></div>
          </div>
          <div><Label>Description</Label><Input value={hDesc} onChange={(e) => setHDesc(e.target.value)} required /></div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Rule Type</Label>
              <Select value={hRule} onChange={(e) => setHRule(e.target.value as "flat" | "price_threshold")}>
                <option value="flat">Flat GST %</option>
                <option value="price_threshold">Price Threshold Slab</option>
              </Select>
            </div>
            <div>
              <Label>Default GST %</Label>
              <Input type="number" value={hRate} onChange={(e) => setHRate(Number(e.target.value))} />
            </div>
          </div>
          {hRule === "price_threshold" && (
            <div className="grid grid-cols-3 gap-2">
              <div><Label>Threshold ₹</Label><Input type="number" value={hThresh} onChange={(e) => setHThresh(Number(e.target.value))} /></div>
              <div><Label>Below %</Label><Input type="number" value={hBelow} onChange={(e) => setHBelow(Number(e.target.value))} /></div>
              <div><Label>Above %</Label><Input type="number" value={hAbove} onChange={(e) => setHAbove(Number(e.target.value))} /></div>
            </div>
          )}
          <Button type="submit" className="w-full">Save Master HSN</Button>
        </Form>
      </Dialog>
    </div>
  );
}
