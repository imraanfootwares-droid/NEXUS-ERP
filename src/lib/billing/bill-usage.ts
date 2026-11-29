import type { PoolClient } from "pg";
import type { BillUsage } from "@/lib/billing/bill-limit";
import { isDesktopMode } from "@/lib/env";

/** Runs on the server. Null when there is no limit (the Windows app). */
export async function loadBillUsage(client: PoolClient, tenantId: string): Promise<BillUsage | null> {
  if (isDesktopMode()) return null;
  const res = await client.query<{ used: number | null; bill_limit: number | null }>(
    "SELECT public.bills_used_this_year($1) AS used, public.bill_limit($1) AS bill_limit",
    [tenantId]
  );
  const row = res.rows[0];
  if (!row || row.bill_limit === null || row.bill_limit === undefined) return null;
  return { used: Number(row.used ?? 0), limit: Number(row.bill_limit) };
}
