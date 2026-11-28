"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { assertAccess } from "@/lib/auth/access";
import { getServerSessionContext } from "@/lib/auth/session";
import { buildBillMessage, toWhatsAppNumber, type ShareableBillKind } from "@/lib/billing/bill-message";
import { signBillShareToken } from "@/lib/billing/share-link";
import { withTenantTx } from "@/lib/db";
import { isDesktopMode } from "@/lib/env";

export interface BillShareInfo {
  partyName: string;
  billNumber: string;
  /** Digits for wa.me, or empty when no usable number is saved. */
  phone: string;
  message: string;
  pdfUrl: string;
  /** False inside the Windows app, where the PDF must be attached by hand. */
  hasLink: boolean;
}

export type BillShareResult = { ok: true; info: BillShareInfo } | { ok: false; error: string };

interface BillRow {
  number: string | null;
  total: string;
  paid: string;
  due: string;
  created_at: Date;
  party: string | null;
  phone: string | null;
  status: string;
  invoice_type: string;
}

const INVOICE_SQL = `
  SELECT i.invoice_number AS number, i.grand_total AS total, i.paid_amount AS paid, i.due_amount AS due,
         i.created_at, i.status, i.invoice_type,
         i.customer_snapshot->>'name' AS party,
         COALESCE(NULLIF(i.customer_snapshot->>'phone', ''), c.phone) AS phone
  FROM public.invoices i
  LEFT JOIN public.customers c ON c.id = i.customer_id AND c.tenant_id = i.tenant_id
  WHERE i.id = $1 AND i.tenant_id = $2`;

const PURCHASE_SQL = `
  SELECT po.bill_number AS number, po.total_amount AS total, po.paid_amount AS paid,
         GREATEST(po.total_amount - po.paid_amount, 0) AS due, po.created_at,
         'final' AS status, 'purchase' AS invoice_type, s.name AS party, s.phone
  FROM public.purchase_orders po
  JOIN public.suppliers s ON s.id = po.supplier_id
  WHERE po.id = $1 AND po.tenant_id = $2`;

/** Everything the "Send on WhatsApp" popup needs for one bill. */
export async function getBillShareAction(kind: ShareableBillKind, billId: string): Promise<BillShareResult> {
  try {
    const parsedKind = z.enum(["invoice", "purchase"]).parse(kind);
    const id = z.string().uuid().parse(billId);
    const ctx = await getServerSessionContext();
    assertAccess(ctx, parsedKind === "purchase" ? "suppliers.manage" : "billing.view");
    const tenant = ctx.tenant;

    const bill = await withTenantTx(
      { tenantId: tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
      async (client) => {
        const res = await client.query<BillRow>(parsedKind === "purchase" ? PURCHASE_SQL : INVOICE_SQL, [
          id,
          tenant.id,
        ]);
        return res.rows[0] ?? null;
      }
    );
    if (!bill) return { ok: false, error: "Bill not found." };
    if (bill.status === "draft" || bill.status === "cancelled") {
      return { ok: false, error: "Draft and cancelled bills cannot be sent." };
    }

    let link: string | null = null;
    if (!isDesktopMode()) {
      const hdrs = await headers();
      const host = hdrs.get("x-forwarded-host") || hdrs.get("host");
      const proto = hdrs.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
      if (host) {
        const token = await signBillShareToken({ kind: parsedKind, billId: id, tenantId: tenant.id });
        link = `${proto}://${host}/api/public/bill/${token}`;
      }
    }

    const partyName = bill.party || "Customer";
    const billNumber = bill.number || (parsedKind === "purchase" ? "Purchase bill" : "Bill");
    return {
      ok: true,
      info: {
        partyName,
        billNumber,
        phone: toWhatsAppNumber(bill.phone) ?? "",
        message: buildBillMessage({
          kind: parsedKind,
          shopName: tenant.name,
          partyName,
          billNumber,
          date: new Date(bill.created_at),
          total: Number(bill.total),
          paid: Number(bill.paid),
          due: Number(bill.due),
          isReturn: bill.invoice_type === "return_credit_note",
          link,
        }),
        pdfUrl: `/api/documents/${parsedKind}/${id}`,
        hasLink: Boolean(link),
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not prepare the bill.";
    return {
      ok: false,
      error: message.startsWith("ACCESS_DENIED") ? "You do not have permission to send this bill." : message,
    };
  }
}
