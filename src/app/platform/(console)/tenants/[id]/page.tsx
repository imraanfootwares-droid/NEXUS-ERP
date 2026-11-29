import { notFound } from "next/navigation";
import { withPlatformTx } from "@/lib/db";
import { findAcceptance } from "@/lib/legal/acceptance";
import { isLegalReady } from "@/lib/legal/operator";
import { readSigningPrivateKey } from "@/lib/platform/license-signing";
import { loadPermissionData } from "@/lib/platform/permission-data";
import type { TenantRow } from "@/types/database";
import {
  TenantStudioClient,
  type TenantPaymentRow,
  type TenantStudioStats,
} from "@/app/platform/_tenant-studio-client";
import type { Person } from "@/components/platform/people-access";
import { loadBillUsage } from "@/lib/billing/bill-usage";

export const dynamic = "force-dynamic";

export default async function PlatformTenantDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const data = await withPlatformTx(async (client) => {
      const [tRes, uRes, statsRes, payRes] = await Promise.all([
        client.query<TenantRow>("SELECT * FROM public.tenants WHERE id = $1", [id]),
        client.query<Person>(
          `SELECT p.id, p.full_name, p.username, p.email, p.phone, p.role, p.is_active,
                  p.must_change_password, p.access_blocked, p.tier_override,
                  COALESCE(p.locked_until > now(), false) AS locked_out,
                  p.last_login_at::text AS last_login_at,
                  p.deleted_at::text AS deleted_at,
                  (SELECT COUNT(*)::int FROM public.invoices inv WHERE inv.tenant_id = $1 AND inv.created_by = p.id AND inv.status <> 'cancelled' AND inv.invoice_type <> 'return_credit_note') AS invoices_created,
                  COALESCE((SELECT SUM(CASE WHEN inv.invoice_type = 'return_credit_note' THEN -inv.grand_total ELSE inv.grand_total END) FROM public.invoices inv WHERE inv.tenant_id = $1 AND inv.created_by = p.id AND inv.status <> 'cancelled'), 0)::float AS sales_total
           FROM public.profiles p
           WHERE p.tenant_id = $1
           ORDER BY p.role, p.created_at`,
          [id]
        ),
        client.query<{
          branch_count: string;
          product_count: string;
          customer_count: string;
          invoice_count: string;
          total_revenue: number;
          revenue_30d: number;
          last_invoice_at: string | null;
        }>(
          `SELECT
             (SELECT COUNT(*) FROM public.branches WHERE tenant_id = $1)::text AS branch_count,
             (SELECT COUNT(*) FROM public.products WHERE tenant_id = $1 AND is_active = true)::text AS product_count,
             (SELECT COUNT(*) FROM public.customers WHERE tenant_id = $1)::text AS customer_count,
             (SELECT COUNT(*) FROM public.invoices WHERE tenant_id = $1 AND status <> 'cancelled' AND invoice_type <> 'return_credit_note')::text AS invoice_count,
             COALESCE((SELECT SUM(CASE WHEN invoice_type = 'return_credit_note' THEN -grand_total ELSE grand_total END) FROM public.invoices WHERE tenant_id = $1 AND status <> 'cancelled'), 0)::float AS total_revenue,
             COALESCE((SELECT SUM(CASE WHEN invoice_type = 'return_credit_note' THEN -grand_total ELSE grand_total END) FROM public.invoices WHERE tenant_id = $1 AND status <> 'cancelled' AND created_at >= now() - interval '30 days'), 0)::float AS revenue_30d,
             (SELECT MAX(created_at)::text FROM public.invoices WHERE tenant_id = $1) AS last_invoice_at`,
          [id]
        ),
        client.query<TenantPaymentRow>(
          `SELECT id, amount::float AS amount, payment_mode, payment_status, reference_no, notes,
                  next_due_date::text AS next_due_date, paid_at::text AS paid_at
           FROM public.tenant_renewal_payments
           WHERE tenant_id = $1
           ORDER BY paid_at DESC
           LIMIT 30`,
          [id]
        ),
      ]);

      if (tRes.rows.length === 0) return null;
      const rawTenant = tRes.rows[0];
      const toIso = (v: unknown): string | null => {
        if (!v) return null;
        if (v instanceof Date) return v.toISOString();
        return String(v);
      };
      // Postgres DATE columns arrive as local-midnight Date objects; format using local
      // calendar parts so IST users never see the day shift back by one.
      const toDateOnly = (v: unknown): string | null => {
        if (!v) return null;
        if (v instanceof Date) {
          const mm = String(v.getMonth() + 1).padStart(2, "0");
          const dd = String(v.getDate()).padStart(2, "0");
          return `${v.getFullYear()}-${mm}-${dd}`;
        }
        return String(v).slice(0, 10);
      };
      const normalizedTenant: TenantRow = {
        ...rawTenant,
        amc_renewal_date: toDateOnly(rawTenant.amc_renewal_date),
        created_at: toIso(rawTenant.created_at) ?? new Date().toISOString(),
        kyc_submitted_at: toIso(rawTenant.kyc_submitted_at),
        kyc_reviewed_at: toIso(rawTenant.kyc_reviewed_at),
        access_blocked_at: toIso(rawTenant.access_blocked_at),
        last_paid_at: toIso(rawTenant.last_paid_at),
        deleted_at: toIso(rawTenant.deleted_at),
        grace_until: toIso(rawTenant.grace_until),
        desktop_last_seen_at: toIso(rawTenant.desktop_last_seen_at),
      };
      // Device secrets stay on the server.
      delete (normalizedTenant as unknown as Record<string, unknown>).desktop_device_token_hash;
      delete (normalizedTenant as unknown as Record<string, unknown>).desktop_revoked_token_hash;
      const s = statsRes.rows[0];
      const stats: TenantStudioStats = {
        branchCount: Number(s?.branch_count ?? 0),
        productCount: Number(s?.product_count ?? 0),
        customerCount: Number(s?.customer_count ?? 0),
        invoiceCount: Number(s?.invoice_count ?? 0),
        totalRevenue: Number(s?.total_revenue ?? 0),
        revenue30d: Number(s?.revenue_30d ?? 0),
        lastInvoiceAt: s?.last_invoice_at ?? null,
      };
      const billUsage = await loadBillUsage(client, id);
      const permissions = await loadPermissionData(client, id);
      const terms = await findAcceptance(client, id);
      return { tenant: normalizedTenant, users: uRes.rows, stats, payments: payRes.rows, permissions, terms, billUsage };
  });

  if (!data) notFound();

  return (
    <TenantStudioClient
      tenant={data.tenant}
      users={data.users}
      stats={data.stats}
      payments={data.payments}
      permissions={data.permissions}
      billUsage={data.billUsage}
      termsAcceptedAt={isLegalReady() ? (data.terms?.acceptedAt ?? null) : undefined}
      signingReady={readSigningPrivateKey() !== null}
    />
  );
}
