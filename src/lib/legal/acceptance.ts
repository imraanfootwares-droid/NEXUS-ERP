import type { PoolClient } from "pg";
import { withPlatformTx } from "@/lib/db";
import { LEGAL_VERSION, isLegalReady } from "./operator";

/**
 * Proof of who agreed to the terms, kept in the audit log: who, which version,
 * when, and from where. No separate table is needed.
 */
export const ACCEPTANCE_ACTION = "legal.accepted";

export interface Acceptance {
  tenantId: string;
  userId: string | null;
  /** Where the tick box was: "signup", "first_use" or "windows_app". */
  via: string;
  version?: string;
  acceptedAt?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

export async function recordAcceptance(client: PoolClient, input: Acceptance): Promise<void> {
  await client.query(
    `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
     VALUES ($1, $2, $3, 'tenant', ($1::uuid)::text, $4)`,
    [
      input.tenantId,
      input.userId,
      ACCEPTANCE_ACTION,
      JSON.stringify({
        version: input.version ?? LEGAL_VERSION,
        via: input.via,
        acceptedAt: input.acceptedAt ?? new Date().toISOString(),
        ip: input.ip ?? null,
        userAgent: input.userAgent?.slice(0, 300) ?? null,
      }),
    ]
  );
}

export async function findAcceptance(
  client: PoolClient,
  tenantId: string,
  version: string = LEGAL_VERSION
): Promise<{ acceptedAt: string; via: string } | null> {
  const res = await client.query<{ accepted_at: string; via: string }>(
    `SELECT COALESCE(metadata->>'acceptedAt', created_at::text) AS accepted_at, metadata->>'via' AS via
     FROM public.audit_logs
     WHERE tenant_id = $1 AND action = $2 AND metadata->>'version' = $3
     ORDER BY created_at ASC LIMIT 1`,
    [tenantId, ACCEPTANCE_ACTION, version]
  );
  const row = res.rows[0];
  return row ? { acceptedAt: row.accepted_at, via: row.via } : null;
}

// Once accepted it stays accepted, so each server instance asks the database only once.
const accepted = new Set<string>();

/** True when a business has not yet agreed to the current terms. */
export async function needsAcceptance(tenantId: string): Promise<boolean> {
  if (!isLegalReady()) return false;
  const key = `${tenantId}:${LEGAL_VERSION}`;
  if (accepted.has(key)) return false;
  try {
    const found = await withPlatformTx((client) => findAcceptance(client, tenantId));
    if (found) accepted.add(key);
    return !found;
  } catch {
    // A database hiccup must not lock a shop out of billing.
    return false;
  }
}
