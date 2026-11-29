import type { PoolClient } from "pg";
import { encodeRestoreValue } from "@/lib/backups/restore-encoding";

/**
 * Complete list of ALL 46 Nexus ERP tables across migrations 0001..0019
 * in foreign-key dependency order for lossless backup & disaster recovery.
 */
export const RESTORE_TABLE_ORDER = [
  "platform_settings",
  "tier_definitions",
  "feature_definitions",
  "permission_definitions",
  "vertical_presets",
  "tenants",
  "tenant_renewal_payments",
  "profiles",
  "password_reset_requests",
  "branches",
  "devices",
  "branch_counters",
  "user_branch_assignments",
  "tenant_role_permissions",
  "audit_logs",
  "tenant_backups",
  "pending_uploads",
  "import_jobs",
  "import_staging",
  "hsn_codes",
  "uoms",
  "variant_axis_definitions",
  "custom_field_definitions",
  "products",
  "product_variants",
  "branch_stock",
  "stock_ledger",
  "bill_templates",
  "customers",
  "suppliers",
  "invoices",
  "invoice_items",
  "invoice_payments",
  "bill_revisions",
  "expenses",
  "day_closes",
  "purchase_orders",
  "purchase_items",
  "supplier_payments",
  "production_batches",
  "production_batch_items",
  "stock_transfers",
  "stock_transfer_items",
  "party_ledger_entries",
  "tenant_enquiries",
  "online_catalogues",
  "landing_enquiries",
  "trash_items",
] as const;

/** Master seed tables that should not be truncated before restoring tenant/business rows. */
const KEEP_SEED_TABLES = new Set([
  "tier_definitions",
  "feature_definitions",
  "permission_definitions",
  "vertical_presets",
]);

export type SnapshotData = Record<string, Array<Record<string, unknown>>>;

export interface SnapshotRow {
  table: string;
  row: Record<string, unknown>;
  /** The values are Postgres's own text and are inserted exactly as they are. */
  asText?: boolean;
}

/** Rows inserted by one statement; PostgreSQL accepts at most 65,535 values at a time. */
const BATCH_ROWS = 500;
const MAX_VALUES = 60_000;

/**
 * Restores rows (arriving one by one, in `RESTORE_TABLE_ORDER`) inside an ACID
 * transaction, so a shop of any size can be restored without holding it all in memory.
 * Nothing is committed unless the whole source is read successfully.
 * Uses `session_replication_role = 'replica'` (when permitted) so immutability triggers
 * (e.g. `trg_invoice_immutable`) and stock triggers never reject or double-apply restored history.
 */
export async function restoreRowsIntoDb(
  client: PoolClient,
  source: AsyncIterable<SnapshotRow>,
  opts?: { clearExisting?: boolean }
): Promise<{ tablesRestored: number; rowsRestored: number }> {
  const restored = new Set<string>();
  let rowsRestored = 0;

  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");

    // Disable user triggers/FK checks inside this transaction only (requires superuser `postgres`)
    await client.query("SAVEPOINT sp_replica");
    try {
      await client.query("SET LOCAL session_replication_role = 'replica'");
    } catch {
      await client.query("ROLLBACK TO SAVEPOINT sp_replica");
    }

    const existingTablesRes = await client.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public'"
    );
    const existingSet = new Set(existingTablesRes.rows.map((r) => r.tablename));
    const known = new Set<string>(RESTORE_TABLE_ORDER);

    if (opts?.clearExisting) {
      const toClear = [...RESTORE_TABLE_ORDER]
        .reverse()
        .filter((t) => existingSet.has(t) && !KEEP_SEED_TABLES.has(t));
      if (toClear.length > 0) {
        await client.query(
          `TRUNCATE TABLE ${toClear.map((t) => `public.${t}`).join(", ")} RESTART IDENTITY CASCADE`
        );
      }
    }

    const typeCache = new Map<string, Map<string, string>>();
    const columnTypes = async (table: string) => {
      const cached = typeCache.get(table);
      if (cached) return cached;
      const typeRes = await client.query<{ column_name: string; data_type: string; is_generated: string }>(
        `SELECT column_name, data_type, is_generated
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1`,
        [table]
      );
      // Skip generated columns so PostgreSQL recomputes them without error
      const types = new Map(
        typeRes.rows.filter((r) => r.is_generated !== "ALWAYS").map((r) => [r.column_name, r.data_type])
      );
      typeCache.set(table, types);
      return types;
    };

    let batch: { table: string; cols: string[]; rows: unknown[][] } | null = null;
    const flush = async () => {
      if (!batch || batch.rows.length === 0) return;
      const { table, cols, rows } = batch;
      const values: unknown[] = [];
      const tuples = rows.map((row) => `(${row.map((v) => `$${values.push(v)}`).join(", ")})`);
      await client.query(
        `INSERT INTO public.${table} (${cols.map((c) => `"${c}"`).join(", ")}) VALUES ${tuples.join(", ")} ON CONFLICT DO NOTHING`,
        values
      );
      rowsRestored += rows.length;
      restored.add(table);
      batch = null;
    };

    for await (const { table, row, asText } of source) {
      if (!known.has(table) || !existingSet.has(table)) continue;
      const types = await columnTypes(table);
      const cols = Object.keys(row).filter((c) => types.has(c));
      if (cols.length === 0) continue;
      if (
        batch &&
        (batch.table !== table ||
          batch.cols.join() !== cols.join() ||
          batch.rows.length >= BATCH_ROWS ||
          (batch.rows.length + 1) * cols.length > MAX_VALUES)
      ) {
        await flush();
      }
      batch ??= { table, cols, rows: [] };
      batch.rows.push(cols.map((c) => (asText ? row[c] : encodeRestoreValue(row[c], types.get(c)))));
    }
    await flush();

    // Resynchronize any serial/identity sequences so future inserts never collide
    const seqRes = await client.query<{ seq_name: string; tbl_name: string; col_name: string }>(
      `SELECT
         pg_get_serial_sequence(format('public.%I', t.relname), a.attname) AS seq_name,
         t.relname AS tbl_name,
         a.attname AS col_name
       FROM pg_class t
       JOIN pg_namespace n ON n.oid = t.relnamespace
       JOIN pg_attribute a ON a.attrelid = t.oid
       WHERE n.nspname = 'public'
         AND t.relkind = 'r'
         AND a.attnum > 0
         AND NOT a.attisdropped
         AND pg_get_serial_sequence(format('public.%I', t.relname), a.attname) IS NOT NULL`
    );
    for (const s of seqRes.rows) {
      if (!s.seq_name) continue;
      await client.query(
        `SELECT setval($1, COALESCE((SELECT MAX("${s.col_name}") FROM public."${s.tbl_name}"), 1), true)`,
        [s.seq_name]
      );
    }

    await client.query("COMMIT");
    return { tablesRestored: restored.size, rowsRestored };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}
