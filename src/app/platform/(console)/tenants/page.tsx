import { redirect } from "next/navigation";
import { AddCustomerDialog } from "@/components/platform/add-customer-dialog";
import {
  TenantsDirectoryClient,
  type DirectoryTenantRow,
} from "@/app/platform/_tenants-directory-client";
import type { Person } from "@/components/platform/people-access";
import { withPlatformTx } from "@/lib/db";

export const dynamic = "force-dynamic";

/** One list for every customer and their people. */
export default async function PlatformCustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; show?: string }>;
}) {
  // Old bookmarks to the tabs that moved to Settings.
  const { tab, show } = await searchParams;
  if (tab === "gst" || tab === "settings") redirect("/platform/settings");

  const { tenants, people } = await withPlatformTx(async (client) => {
    const [tenantsRes, peopleRes] = await Promise.all([
      client.query<DirectoryTenantRow>(
        `SELECT t.id, t.name, t.slug, t.vertical_key, t.tier, t.status, t.kyc_status,
                t.kyc_phone, t.kyc_gstin, t.kyc_address, t.kyc_rejection_reason,
                t.app_channel, t.access_blocked, t.grace_until::text AS grace_until,
                t.desktop_last_seen_at::text AS desktop_last_seen_at, t.desktop_machine_code,
                t.deleted_at::text AS deleted_at, t.custom_domain, t.feature_overrides,
                t.amc_renewal_date::text,
                t.yearly_renewal_price::float AS yearly_renewal_price,
                t.payment_status,
                public.bills_used_this_year(t.id) AS bills_used,
                public.bill_limit(t.id) AS bill_limit,
                COALESCE((SELECT SUM(rp.amount) FROM public.tenant_renewal_payments rp WHERE rp.tenant_id = t.id), 0)::float AS total_collected
         FROM public.tenants t
         ORDER BY (t.kyc_status = 'pending') DESC, t.created_at DESC`
      ),
      client.query<Person>(
        `SELECT id, tenant_id, role, full_name, username, email, phone, is_active, tier_override,
                access_blocked, must_change_password, COALESCE(locked_until > now(), false) AS locked_out,
                last_login_at::text AS last_login_at
         FROM public.profiles
         WHERE is_platform_admin = false AND deleted_at IS NULL
         ORDER BY role, full_name`
      ),
    ]);
    return { tenants: tenantsRes.rows, people: peopleRes.rows };
  });

  return (
    <div className="space-y-3.5">
      <div className="flex items-center justify-between gap-3">
        <h1>Customers</h1>
        <AddCustomerDialog />
      </div>
      <TenantsDirectoryClient key={show ?? "all"} tenants={tenants} people={people} initialFilter={show} />
    </div>
  );
}
