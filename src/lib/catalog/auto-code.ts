import type { PoolClient } from "pg";

/** Letters from the product name: "Green Sandal" → "GS", "Basmati Rice 5kg" → "BR5". */
export function codePrefix(name: string): string {
  const words = name
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const prefix = words.map((w) => w[0]).join("").slice(0, 4);
  return prefix || "ITEM";
}

/**
 * A code for a product saved without one: the name's initials and the next free number
 * for them, e.g. GS-0001, GS-0002. Runs inside the saving transaction.
 */
export async function nextAutoModelCode(client: PoolClient, tenantId: string, name: string): Promise<string> {
  const prefix = codePrefix(name);
  const res = await client.query<{ n: number | null }>(
    `SELECT MAX((regexp_match(model_code, '^' || $2 || '-([0-9]+)$'))[1]::int) AS n
     FROM public.products WHERE tenant_id = $1 AND model_code LIKE $2 || '-%'`,
    [tenantId, prefix]
  );
  let n = Number(res.rows[0]?.n ?? 0) + 1;
  // A code typed by hand could already use the next number.
  for (;;) {
    const code = `${prefix}-${String(n).padStart(4, "0")}`;
    const taken = await client.query("SELECT 1 FROM public.products WHERE tenant_id = $1 AND model_code = $2", [tenantId, code]);
    if (!taken.rowCount) return code;
    n++;
  }
}
