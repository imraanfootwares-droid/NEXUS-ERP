import { getBranchScope } from "@/lib/auth/active-branch";
import Link from "next/link";
import { TierLockOverlay } from "@/components/ui/kpi-grid";
import { canAccess } from "@/lib/auth/access";
import { getServerSessionContext } from "@/lib/auth/session";
import { withTenantTx } from "@/lib/db";
import { isDesktopMode } from "@/lib/env";
import { BillingLedgerClient } from "./_client";

export const dynamic = "force-dynamic";

/** Bills shown at once. Older ones are on the next pages, and the search covers all of them. */
const BILLS_PER_PAGE = isDesktopMode() ? 500 : 200;

/** Bill kinds the list can show. Returns (credit notes) are made from GST bills, so they stay with them. */
const KINDS = {
  all: { label: "All bills", types: ["sale", "estimate_bill_of_supply", "return_credit_note"] },
  gst: { label: "GST bills", types: ["sale", "return_credit_note"] },
  normal: { label: "Normal bills", types: ["estimate_bill_of_supply"] },
} as const;
type Kind = keyof typeof KINDS;

export default async function BillingLedgerPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string; type?: string }>;
}) {
  const ctx = await getServerSessionContext();
  if (!ctx || !ctx.tenant) return null;

  if (!canAccess(ctx, "billing.view").allowed) {
    return <TierLockOverlay featureKey="gst_billing_pdf" />;
  }

  const asked = await searchParams;
  const search = String(asked.q ?? "").trim().slice(0, 60);
  const page = Math.max(1, Math.floor(Number(asked.page) || 1));
  const kind: Kind = asked.type === "gst" || asked.type === "normal" ? asked.type : "all";
  const scope = await getBranchScope(ctx);
  const { found, counts } = await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      const matches = `i.tenant_id = $1 AND i.branch_id = ANY($2::uuid[])
           AND ($3 = '' OR i.invoice_number ILIKE '%' || $3 || '%'
                OR i.customer_snapshot->>'name' ILIKE '%' || $3 || '%'
                OR i.customer_snapshot->>'phone' ILIKE '%' || $3 || '%')`;
      const res = await client.query<{
        id: string;
        invoice_number: string | null;
        invoice_type: string;
        branch_name: string;
        customer_name: string;
        customer_id: string | null;
        grand_total: string;
        paid_amount: string;
        due_amount: string;
        status: string;
        has_oversold: boolean;
        created_at: string;
        creator_name: string | null;
        creator_login: string | null;
        creator_role: string | null;
      }>(
        `SELECT i.id, i.invoice_number, i.invoice_type, b.name AS branch_name,
                COALESCE(i.customer_snapshot->>'name', 'Walk-In') AS customer_name, i.customer_id,
                i.grand_total::text, i.paid_amount::text, i.due_amount::text,
                i.status, i.has_oversold, i.created_at,
                p.full_name AS creator_name,
                COALESCE(p.username, p.email) AS creator_login,
                p.role AS creator_role
         FROM public.invoices i
         JOIN public.branches b ON b.id = i.branch_id
         LEFT JOIN public.profiles p ON p.id = i.created_by
         WHERE ${matches} AND i.invoice_type = ANY($5::text[])
         ORDER BY i.created_at DESC
         LIMIT ${BILLS_PER_PAGE + 1} OFFSET $4`,
        [ctx.tenant!.id, scope.ids, search, (page - 1) * BILLS_PER_PAGE, KINDS[kind].types]
      );
      const countRes = await client.query<{ all: string; gst: string; normal: string }>(
        `SELECT COUNT(*) FILTER (WHERE i.invoice_type = ANY($4::text[]))::text AS all,
                COUNT(*) FILTER (WHERE i.invoice_type = ANY($5::text[]))::text AS gst,
                COUNT(*) FILTER (WHERE i.invoice_type = ANY($6::text[]))::text AS normal
         FROM public.invoices i
         WHERE ${matches}`,
        [ctx.tenant!.id, scope.ids, search, KINDS.all.types, KINDS.gst.types, KINDS.normal.types]
      );
      const c = countRes.rows[0];
      return {
        found: res.rows,
        counts: { all: Number(c?.all ?? 0), gst: Number(c?.gst ?? 0), normal: Number(c?.normal ?? 0) } as Record<Kind, number>,
      };
    }
  );

  // One extra row is read only to know whether an older page exists.
  const invoices = found.slice(0, BILLS_PER_PAGE);
  const hasOlder = found.length > BILLS_PER_PAGE;
  const pageLink = (n: number, k: Kind = kind) => {
    const query = new URLSearchParams({
      ...(search ? { q: search } : {}),
      ...(k !== "all" ? { type: k } : {}),
      ...(n > 1 ? { page: String(n) } : {}),
    });
    return `/dashboard/billing${query.size ? `?${query}` : ""}`;
  };
  const pager =
    page > 1 || hasOlder ? (
      <nav aria-label="Bill pages" className="flex items-center justify-end gap-3 text-[12.5px]">
        <span className="text-[#77777d]">Page {page}</span>
        {page > 1 && (
          <Link href={pageLink(page - 1)} className="font-medium text-sky-700 underline">
            Newer bills
          </Link>
        )}
        {hasOlder && (
          <Link href={pageLink(page + 1)} className="font-medium text-sky-700 underline">
            Older bills
          </Link>
        )}
      </nav>
    ) : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1>All Bills</h1>
          <p className="mt-0.5 text-[12.5px] text-[#77777d]">
            View, edit, print, return, or check edit history &amp; revert any bill.
          </p>
        </div>
        {canAccess(ctx, "billing.create").allowed && (
          <Link
            href="/dashboard/billing/new"
            className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700"
          >
            + New Bill
          </Link>
        )}
      </div>

      <nav aria-label="Bill type" className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
        {(Object.keys(KINDS) as Kind[]).map((k) => (
          <Link
            key={k}
            href={pageLink(1, k)}
            aria-current={k === kind ? "page" : undefined}
            className={
              k === kind
                ? "rounded-full bg-[#171717] px-3.5 py-1.5 font-medium text-white"
                : "rounded-full bg-white px-3.5 py-1.5 font-medium text-[#3f3f46] shadow-[0_0_0_1px_rgba(0,0,0,.1)] hover:bg-[#f4f4f5]"
            }
          >
            {KINDS[k].label} ({counts[k].toLocaleString("en-IN")})
          </Link>
        ))}
      </nav>

      {(search || page > 1 || hasOlder) && (
        <form method="get" className="ui-surface flex flex-wrap items-center gap-2 p-3 text-[12.5px]">
          <label htmlFor="bill-search" className="font-medium text-[#27272a]">
            Find any bill, however old
          </label>
          <input
            id="bill-search"
            name="q"
            defaultValue={search}
            placeholder="Bill number, customer name or phone"
            className="min-h-[36px] min-w-[220px] flex-1 rounded-lg border border-[#e5e5e7] bg-white px-3"
          />
          {kind !== "all" && <input type="hidden" name="type" value={kind} />}
          <button type="submit" className="min-h-[36px] cursor-pointer rounded-lg bg-[#171717] px-3.5 font-medium text-white">
            Search all bills
          </button>
          {search && (
            <Link href={kind === "all" ? "/dashboard/billing" : `/dashboard/billing?type=${kind}`} className="text-sky-700 underline">
              Show newest bills
            </Link>
          )}
        </form>
      )}

      <BillingLedgerClient
        key={`${search}:${page}:${kind}`}
        invoices={invoices}
        canEdit={canAccess(ctx, "billing.edit").allowed}
        canCancel={canAccess(ctx, "billing.cancel").allowed}
        canReturn={canAccess(ctx, "billing.process_return").allowed}
        canUseHistory={canAccess(ctx, "billing.history").allowed}
        canReceive={canAccess(ctx, "customers.manage", { isMutation: true }).allowed}
        hasTrash={Boolean(ctx.enabledFeatures.trash_bin)}
      />
      {pager}
    </div>
  );
}
