"use client";

import React, { useState } from "react";
import { useShopUnit } from "@/components/providers/shop-unit";
import { useRouter } from "next/navigation";
import * as XLSX from "xlsx";
import { Download, Upload } from "lucide-react";
import { toast } from "sonner";
import { commitImportJobAction, createImportJobAction, stageImportChunkAction } from "@/actions/inventory";
import { Alert, Button, Card, CardContent, Label, Select } from "@/components/ui/primitives";
import { buildStockTemplateWorkbook, parseStockRows, type ParsedStockRow } from "@/lib/import/stock-parser";
import type { BranchRow } from "@/types/database";

export function StockImportClient({
  branches,
  axisNames,
  customFieldKeys,
}: {
  branches: BranchRow[];
  axisNames: string[];
  customFieldKeys: string[];
}) {
  const router = useRouter();
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const shopUnit = useShopUnit();
  const [validRows, setValidRows] = useState<ParsedStockRow[]>([]);
  const [errors, setErrors] = useState<Array<{ rowNo: number; message: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [staged, setStaged] = useState(0);

  const downloadTemplate = () => {
    const bytes = buildStockTemplateWorkbook(axisNames, customFieldKeys, shopUnit.One);
    const blob = new Blob([bytes.buffer as ArrayBuffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "nexus-erp-stock-template.xlsx";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    try {
      // CSV is read as UTF-8 text, so Hindi names and barcodes starting with 0 stay as typed.
      const wb = /\.csv$/i.test(file.name)
        ? XLSX.read(await file.text(), { type: "string", raw: true })
        : XLSX.read(await file.arrayBuffer(), { type: "array" });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const json = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet);
      const parsed = parseStockRows(json, axisNames, customFieldKeys, shopUnit.One);
      setValidRows(parsed.validRows);
      setErrors(parsed.errors);
      if (json.length === 0) toast.error("This file has no rows.");
    } catch {
      setValidRows([]);
      setErrors([]);
      toast.error("This file could not be read. Save it as .xlsx or .csv and try again.");
    } finally {
      // So the same file can be chosen again after correcting it.
      input.value = "";
    }
  };

  const commitImport = async () => {
    if (validRows.length === 0) return;
    setBusy(true);
    try {
      const jobId = await createImportJobAction(branchId, validRows.length);
      for (let i = 0; i < validRows.length; i += 500) {
        const chunk = validRows.slice(i, i + 500).map((r) => ({
          rowNo: r.rowNo,
          payload: r as unknown as Record<string, unknown>,
        }));
        await stageImportChunkAction(jobId, chunk);
        setStaged(Math.min(validRows.length, i + 500));
      }
      const res = await commitImportJobAction(jobId);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(`Imported ${res.committed_rows} rows atomically!`);
      router.push("/dashboard/stock");
      router.refresh();
    } catch {
      toast.error("The import did not finish, so nothing was added. Please try again.");
    } finally {
      setStaged(0);
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div className="w-full sm:w-64">
              <Label>Target Branch for Opening Stock</Label>
              <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
              </Select>
            </div>
            <Button variant="outline" onClick={downloadTemplate}>
              <Download className="h-4 w-4" /> Download .xlsx Template
            </Button>
          </div>

          <div className="rounded-[10px] border-2 border-dashed border-slate-300 p-6 text-center">
            <Upload className="h-8 w-8 mx-auto text-slate-400 mb-2" />
            <p className="text-sm font-medium text-slate-700 mb-2">Upload Excel (.xlsx) or CSV (.csv)</p>
            <input type="file" accept=".xlsx,.xls,.csv" onChange={handleFile} className="text-xs" />
          </div>

          {errors.length > 0 && (
            <Alert variant="danger" title={`${errors.length} Row Validation Error(s)`}>
              <ul className="list-disc pl-4 text-xs space-y-0.5 max-h-32 overflow-y-auto">
                {errors.slice(0, 200).map((er, i) => (
                  <li key={i}>Row {er.rowNo}: {er.message}</li>
                ))}
                {errors.length > 200 && <li>…and {errors.length - 200} more.</li>}
              </ul>
            </Alert>
          )}

          {validRows.length > 0 && (
            <div className="flex items-center justify-between rounded-[10px] bg-emerald-50 border border-emerald-200 p-4">
              <div className="text-sm text-emerald-900">
                <strong>{validRows.length}</strong> valid rows ready to commit atomically.
              </div>
              <Button onClick={commitImport} disabled={busy || errors.length > 0}>
                {busy ? (staged < validRows.length ? `Uploading ${staged} of ${validRows.length}...` : "Saving...") : "Commit All Rows"}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
