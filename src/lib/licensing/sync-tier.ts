import { TIER_META } from "@/lib/constants/saas";
import { withPlatformTx } from "@/lib/db";
import { isConfigured, isDesktopMode } from "@/lib/env";
import type { LicenseEvaluation } from "@/lib/licensing/types";

/**
 * Synchronizes the Super Admin's signed license tier, feature overrides, and limits
 * into the local desktop PostgreSQL `tenants` table whenever a license/upgrade code is redeemed.
 */
export async function syncLicenseTierToLocalDb(lic: LicenseEvaluation): Promise<void> {
  if (!isDesktopMode() || !isConfigured.db || lic.locked) return;
  const meta = TIER_META[lic.tier];
  const maxUsers = lic.maxUsers ?? meta.maxUsers;
  const maxBranches = lic.maxBranches ?? meta.maxBranches;
  const maxStorageMb = lic.maxStorageMb ?? 1024;

  try {
    await withPlatformTx(async (client) => {
      await client.query(
        `UPDATE public.tenants
         SET tier = $1,
             feature_overrides = $2::jsonb,
             max_users = $3,
             max_branches = $4,
             max_storage_mb = GREATEST(max_storage_mb, $5),
             kyc_status = 'approved',
             kyc_rejection_reason = NULL`,
        [
          lic.tier,
          JSON.stringify(lic.featureOverrides ?? {}),
          maxUsers,
          maxBranches,
          maxStorageMb,
        ]
      );
    });
  } catch {
    // Non-fatal if DB has not yet been seeded or tenant not created yet
  }
}
