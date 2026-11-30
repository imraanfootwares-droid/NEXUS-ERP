import type { PoolClient } from "pg";

/**
 * Trash keeps a deleted record's database rows exactly as they were, so a restore
 * brings back every column: who made it, when to the microsecond, its offline
 * numbering, and the ledger notes typed against it.
 */
export type SavedTable =
  | "invoices"
  | "invoice_items"
  | "invoice_payments"
  | "purchase_orders"
  | "purchase_items"
  | "supplier_payments"
  | "party_ledger_entries";

export type SavedRow = Record<string, unknown>;

/** `where` is written by our own code; every value in it goes through `params`. */
export async function saveRows(client: PoolClient, table: SavedTable, where: string, params: unknown[]): Promise<SavedRow[]> {
  const res = await client.query<{ row: SavedRow }>(`SELECT to_jsonb(t) AS row FROM public.${table} t WHERE ${where}`, params);
  return res.rows.map((r) => r.row);
}

export async function insertSavedRows(
  client: PoolClient,
  table: SavedTable,
  rows: SavedRow[] | undefined,
  tenantId: string
): Promise<void> {
  if (!rows?.length) return;
  const known = await client.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
    [table]
  );
  // Only the columns the saved row has: one added since the delete takes its default.
  const columns = known.rows
    .map((r) => r.column_name)
    .filter((c) => c in rows[0])
    .map((c) => `"${c}"`)
    .join(", ");
  await client.query(
    `INSERT INTO public.${table} (${columns})
     SELECT ${columns} FROM jsonb_populate_recordset(NULL::public.${table}, $1::jsonb)`,
    [JSON.stringify(rows.map((row) => ({ ...row, tenant_id: tenantId })))]
  );
}
