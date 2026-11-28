import type { ExportCell, ExportSheet } from "./full-export";
import { buildExportPdf } from "./full-export-pdf";
import { isDesktopMode } from "@/lib/env";

const MONEY = /(amount|total|value|cgst|sgst|igst|itc_|qty|quantity)/i;
/** Columns that are rates, so adding them up would be meaningless. */
const NOT_SUMMED = /(rate|avg_cost)/i;
const reportRowLimit = () => (isDesktopMode() ? 5000 : 1000);

/** One report as a printable PDF with every column and a totals line. */
export async function buildReportPdf(
  rows: Array<Record<string, unknown>>,
  title: string,
  logo: string | null = null
): Promise<Buffer> {
  const columns = rows.length > 0 ? Object.keys(rows[0]) : ["No records in this period"];
  const cell = (value: unknown): ExportCell =>
    value === null || value === undefined
      ? null
      : value instanceof Date
        ? new Date(value.getTime() - value.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
        : typeof value === "object"
          ? JSON.stringify(value)
          : (value as ExportCell);
  const body: ExportCell[][] = rows.map((row) => columns.map((c) => cell(row[c])));
  // Shown first, so a long report cut at the row limit still carries its totals.
  if (rows.length > 0) {
    body.unshift(
      columns.map((c, i) => {
        if (i === 0) return "TOTAL";
        if (!MONEY.test(c) || NOT_SUMMED.test(c)) return null;
        return rows.reduce((sum, row) => sum + Number(row[c] ?? 0), 0).toFixed(2);
      })
    );
  }
  const sheet: ExportSheet = { table: "report", label: title, columns, rows: body };
  return buildExportPdf([sheet], title, new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }), {
    columnLimit: columns.length,
    rowLimit: reportRowLimit(),
    logo,
  });
}
