import type { PoolClient } from "pg";

export type RoleFlags = { owner: boolean; branch_admin: boolean; worker: boolean };

/** Default role permissions plus each business's own choices (one business when an id is given). */
export async function loadPermissionData(client: PoolClient, tenantId?: string) {
  const globalRes = await client.query<{
    permission_key: string;
    default_owner: boolean;
    default_branch_admin: boolean;
    default_worker: boolean;
  }>("SELECT permission_key, default_owner, default_branch_admin, default_worker FROM public.permission_definitions");
  const tenantRes = await client.query<{
    tenant_id: string;
    role: keyof RoleFlags;
    permission_key: string;
    allowed: boolean;
  }>(
    `SELECT tenant_id, role, permission_key, allowed FROM public.tenant_role_permissions
     WHERE $1::uuid IS NULL OR tenant_id = $1::uuid`,
    [tenantId ?? null]
  );

  const globalDefaults: Record<string, RoleFlags> = {};
  for (const r of globalRes.rows) {
    globalDefaults[r.permission_key] = {
      owner: r.default_owner,
      branch_admin: r.default_branch_admin,
      worker: r.default_worker,
    };
  }

  const tenantOverrides: Record<string, Record<string, RoleFlags>> = {};
  for (const r of tenantRes.rows) {
    tenantOverrides[r.tenant_id] ??= {};
    tenantOverrides[r.tenant_id][r.permission_key] ??= {
      ...(globalDefaults[r.permission_key] ?? { owner: true, branch_admin: false, worker: false }),
    };
    tenantOverrides[r.tenant_id][r.permission_key][r.role] = r.allowed;
  }

  return { globalDefaults, tenantOverrides };
}
