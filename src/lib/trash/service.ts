import type { PoolClient } from "pg";
import { isDesktopMode } from "@/lib/env";

export type TrashEntityType = "invoice" | "purchase" | "expense" | "ledger_entry";

export interface TrashItemRow {
  id: string;
  tenant_id: string;
  entity_type: TrashEntityType;
  entity_id: string;
  title: string;
  subtitle: string | null;
  amount: number;
  snapshot: Record<string, unknown>;
  deleted_by_name: string | null;
  deleted_at: string;
  expires_at: string;
}

/**
 * Lazily purges expired trash items (>15 days old) for this tenant on Cloud.
 * On the offline Windows Desktop app the shop owns their data on their own PC,
 * so deleted items are NEVER auto-purged (soft delete is permanent until the owner empties Trash).
 */
export async function purgeExpiredTrashForTenant(client: PoolClient, tenantId: string): Promise<number> {
  if (isDesktopMode()) return 0;
  const res = await client.query(
    "DELETE FROM public.trash_items WHERE tenant_id = $1 AND expires_at <= now()",
    [tenantId]
  );
  return res.rowCount ?? 0;
}

/**
 * Soft-deletes a bill, purchase bill, expense, or ledger entry into the Trash Bin
 * (15-day auto-clear on Cloud; never auto-cleared on Desktop).
 */
export async function moveItemToTrash(
  client: PoolClient,
  params: {
    tenantId: string;
    entityType: TrashEntityType;
    entityId: string;
    title: string;
    subtitle?: string | null;
    amount: number;
    snapshot: unknown;
    deletedBy: string;
    deletedByName: string;
  }
) {
  await purgeExpiredTrashForTenant(client, params.tenantId);
  const retention = isDesktopMode() ? "100 years" : "15 days";
  await client.query(
    `INSERT INTO public.trash_items
       (tenant_id, entity_type, entity_id, title, subtitle, amount, snapshot, deleted_by, deleted_by_name, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, now() + $10::interval)`,
    [
      params.tenantId,
      params.entityType,
      params.entityId,
      params.title,
      params.subtitle ?? null,
      Number(params.amount || 0),
      JSON.stringify(params.snapshot ?? {}),
      params.deletedBy,
      params.deletedByName,
      retention,
    ]
  );
}
