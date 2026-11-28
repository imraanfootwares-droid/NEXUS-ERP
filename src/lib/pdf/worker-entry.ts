// Runs on the second thread of the Windows app. Bundled by desktop/build-desktop.mjs.
import { parentPort, workerData } from "worker_threads";
import { buildExportPdfHere } from "@/lib/exports/full-export-pdf";
import { renderCatalogueHere, renderPartyLedgerHere, renderStockValuationHere } from "@/lib/pdf/documents";

const renderers: Record<string, (data: never) => Promise<Buffer>> = {
  catalogue: renderCatalogueHere,
  "party-ledger": renderPartyLedgerHere,
  "stock-valuation": renderStockValuationHere,
  tables: buildExportPdfHere,
};

const { kind, data } = workerData as { kind: string; data: never };

renderers[kind](data).then(
  (pdf) => parentPort!.postMessage({ pdf }),
  (error: unknown) => parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) })
);
