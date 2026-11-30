import type { PoolClient } from "pg";
import { isValidGstin } from "@/lib/gst/gstin";
import { VERTICAL_PRESETS } from "@/lib/catalog/verticals";
import { INDIAN_STATES, PERMISSION_DEFINITIONS, type FeatureKey, type TierKey } from "@/lib/constants/saas";
import type { AppChannel } from "@/lib/platform/customer-state";
import type { VerticalKey } from "@/types/database";

export interface SignupWorkspaceInput {
  businessName: string;
  verticalKey: VerticalKey;
  ownerName: string;
  email: string;
  passwordHash: string;
  phone: string | null;
  gstin: string | null;
  address: string | null;
  appChannel: AppChannel;
  kycStatus: "pending" | "approved";
  tier: TierKey;
  featureOverrides: Partial<Record<FeatureKey, boolean>>;
  maxUsers: number;
  maxBranches: number;
  maxStorageMb: number;
}

/**
 * Creates a self-registered business with its owner. Shared by web sign-up,
 * Windows app sign-up on the PC, and the cloud record of that Windows app sign-up.
 */
export async function provisionSignupWorkspace(
  client: PoolClient,
  input: SignupWorkspaceInput
): Promise<{ tenantId: string; userId: string }> {
  const email = input.email.trim().toLowerCase();
  const emailCheck = await client.query<{ id: string }>(
    "SELECT id FROM public.profiles WHERE LOWER(email) = $1 LIMIT 1",
    [email]
  );
  if (emailCheck.rows.length > 0) {
    throw new Error("An account with this email already exists. Please sign in instead.");
  }

  const baseSlug =
    input.businessName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "workspace";
  const slugCheck = await client.query<{ id: string }>(
    "SELECT id FROM public.tenants WHERE slug = $1 LIMIT 1",
    [baseSlug]
  );
  const slug =
    slugCheck.rows.length > 0 ? `${baseSlug}-${Math.random().toString(36).slice(2, 6)}` : baseSlug;

  const tRes = await client.query<{ id: string }>(
    `INSERT INTO public.tenants (
       name, slug, vertical_key, tier, feature_overrides, max_users, max_branches, max_storage_mb,
       kyc_status, kyc_phone, kyc_gstin, kyc_address, kyc_submitted_at, app_channel
     )
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12, now(), $13)
     RETURNING id`,
    [
      input.businessName.trim(),
      slug,
      input.verticalKey,
      input.tier,
      JSON.stringify(input.featureOverrides),
      input.maxUsers,
      input.maxBranches,
      input.maxStorageMb,
      input.kycStatus,
      input.phone,
      input.gstin,
      input.address,
      input.appChannel,
    ]
  );
  const tenantId = tRes.rows[0].id;

  for (const p of PERMISSION_DEFINITIONS) {
    for (const role of ["owner", "branch_admin", "worker"] as const) {
      await client.query(
        `INSERT INTO public.tenant_role_permissions (tenant_id, role, permission_key, allowed)
         VALUES ($1, $2, $3, $4)`,
        [tenantId, role, p.key, p[role]]
      );
    }
  }

  const preset = VERTICAL_PRESETS[input.verticalKey];
  await client.query("INSERT INTO public.uoms (tenant_id, code, allow_decimal) VALUES ($1, $2, $3)", [
    tenantId,
    preset.defaultUom,
    preset.allowDecimal,
  ]);

  // The state decides CGST+SGST or IGST. A GST number starts with it; otherwise Tamil
  // Nadu, the same default as everywhere else. It can be changed in Shops & Team.
  // The sign-up box also takes a PAN or registration number; only a GSTIN is printed as one.
  const typed = input.gstin?.trim().toUpperCase() ?? "";
  const gstin = isValidGstin(typed) ? typed : null;
  const fromGstin = gstin?.slice(0, 2) ?? "";
  const stateCode = fromGstin in INDIAN_STATES ? fromGstin : "33";
  const bRes = await client.query<{ id: string }>(
    // The address and phone given at sign-up go on the first bills, which must show the seller's address.
    `INSERT INTO public.branches (tenant_id, name, code, type, state_code, gstin, address, phone, is_default)
     VALUES ($1, 'Main Branch', 'MAIN', 'retail', $2, $3, $4, $5, true)
     RETURNING id`,
    [tenantId, stateCode, gstin, input.address?.trim() || null, input.phone?.trim() || null]
  );

  const pRes = await client.query<{ id: string }>(
    `INSERT INTO public.profiles (tenant_id, role, full_name, email, phone, username, password_hash, must_change_password)
     VALUES ($1, 'owner', $2, $3, $4, NULL, $5, false)
     RETURNING id`,
    [tenantId, input.ownerName.trim(), email, input.phone, input.passwordHash]
  );

  await client.query(
    "INSERT INTO public.user_branch_assignments (user_id, branch_id, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
    [pRes.rows[0].id, bRes.rows[0].id, tenantId]
  );

  return { tenantId, userId: pRes.rows[0].id };
}
