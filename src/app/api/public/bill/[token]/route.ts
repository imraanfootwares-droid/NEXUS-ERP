import { NextResponse, type NextRequest } from "next/server";
import { loadInvoiceForPdf, renderInvoicePdf } from "@/lib/billing/invoice-pdf";
import { loadPurchaseForPdf, renderPurchasePdf } from "@/lib/billing/purchase-pdf";
import { verifyBillShareToken } from "@/lib/billing/share-link";
import { withTenantTx } from "@/lib/db";
import { isConfigured } from "@/lib/env";
import type { TenantRow } from "@/types/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const gone = (message: string) =>
  new NextResponse(message, { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });

/** The PDF behind a bill link sent on WhatsApp. The signed, expiring token is the permission. */
export async function GET(_request: NextRequest, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const claims = await verifyBillShareToken(token);
  if (!claims || !isConfigured.db) {
    return gone("This bill link is invalid or has expired. Please ask the shop to send it again.");
  }

  const loaded = await withTenantTx({ tenantId: claims.tenantId, isPlatformAdmin: false }, async (client) => {
    const res = await client.query<TenantRow>("SELECT * FROM public.tenants WHERE id = $1", [claims.tenantId]);
    const tenant = res.rows[0];
    if (!tenant || tenant.deleted_at) return null;
    if (claims.kind === "purchase") {
      const data = await loadPurchaseForPdf(client, tenant, claims.billId);
      return data ? ({ tenant, kind: "purchase", data } as const) : null;
    }
    const data = await loadInvoiceForPdf(client, tenant, claims.billId);
    if (!data || data.inv.status === "draft" || data.inv.status === "cancelled") return null;
    return { tenant, kind: "invoice", data } as const;
  });
  if (!loaded) return gone("This bill is no longer available. Please contact the shop.");

  const { pdf, filename } =
    loaded.kind === "purchase"
      ? await renderPurchasePdf(loaded.tenant, loaded.data)
      : await renderInvoicePdf(loaded.tenant, loaded.data);

  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
