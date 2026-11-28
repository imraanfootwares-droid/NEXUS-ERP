import crypto from "crypto";
import fs from "fs";
import path from "path";
import { TIER_META, type FeatureKey, type TierKey } from "@/lib/constants/saas";
import { signLicensePayload } from "@/lib/licensing/crypto";
import type { LicensePayload } from "@/lib/licensing/types";
import { DESKTOP_AUTO_GRACE_DAYS, dueDateEndIso, type AppChannel } from "@/lib/platform/customer-state";

/**
 * Server-only (web app) signing of Windows app licenses. The private key never
 * ships inside the installer; it lives in the web host's environment.
 */
export function readSigningPrivateKey(): string | null {
  const fromEnv = (process.env.NEXUS_LICENSE_PRIVATE_KEY || "").replace(/\\n/g, "\n").trim();
  if (fromEnv) return fromEnv;
  if (process.env.DEPLOYMENT_TARGET === "desktop") return null;
  const keyFile = path.resolve(/*turbopackIgnore: true*/ process.cwd(), ".license-keys", "private.pem");
  if (fs.existsSync(/*turbopackIgnore: true*/ keyFile)) {
    return fs.readFileSync(/*turbopackIgnore: true*/ keyFile, "utf8").trim();
  }
  return null;
}

/** Columns needed to sign a license for one business. */
export const LICENSE_TENANT_COLUMNS = `id, name, tier, status, app_channel, kyc_status,
  feature_overrides, max_users, max_branches, max_storage_mb,
  amc_renewal_date::text AS amc_renewal_date, grace_until::text AS grace_until,
  yearly_renewal_price::float AS yearly_renewal_price,
  access_blocked, access_block_message, access_block_amount::float AS access_block_amount,
  deleted_at::text AS deleted_at`;

export interface LicenseTenant {
  id: string;
  name: string;
  tier: TierKey;
  status: string;
  app_channel: AppChannel;
  kyc_status: string;
  feature_overrides: Partial<Record<FeatureKey, boolean>> | null;
  max_users: number;
  max_branches: number;
  max_storage_mb: number;
  amc_renewal_date: string | null;
  grace_until: string | null;
  yearly_renewal_price: number | null;
  access_blocked: boolean | null;
  access_block_message: string | null;
  access_block_amount: number | null;
  deleted_at: string | null;
}

export function buildLicensePayload(
  t: LicenseTenant,
  opts: { machineId: string; contact: string | null; blockedReason?: string; nowMs?: number }
): LicensePayload {
  const now = opts.nowMs ?? Date.now();
  const blockedReason =
    opts.blockedReason ??
    (t.deleted_at
      ? "This account has been closed. Please contact the administrator."
      : t.app_channel !== "desktop"
        ? "Your plan now uses the Nexus ERP web app. Please contact the administrator."
        : t.access_blocked || t.status === "suspended"
          ? t.access_block_message ||
            "Your access has been paused by the administrator due to pending payment. Locking does not delete your data."
          : null);

  const price = Number(t.yearly_renewal_price ?? TIER_META[t.tier].priceInr);
  // A business with no renewal date set gets a rolling one-year license.
  const dueDate = t.amc_renewal_date
    ? dueDateEndIso(t.amc_renewal_date)
    : new Date(now + 365 * 24 * 60 * 60 * 1000).toISOString();

  return {
    v: 1,
    licenseId: `LIC-${t.id.slice(0, 8).toUpperCase()}`,
    shopName: t.name,
    machineId: opts.machineId,
    status: blockedReason ? "blocked" : "active",
    tier: t.tier,
    featureOverrides: t.feature_overrides ?? null,
    maxUsers: t.max_users,
    maxBranches: t.max_branches,
    maxStorageMb: t.max_storage_mb,
    dueDate,
    amountDue: Math.max(0, Number(blockedReason ? t.access_block_amount ?? price : price) || 0),
    currency: "INR",
    reminderDays: 3,
    autoGraceDays: DESKTOP_AUTO_GRACE_DAYS,
    customGraceUntil: t.grace_until ? new Date(t.grace_until).toISOString() : null,
    message: blockedReason,
    contact: opts.contact,
    issuedAt: new Date(now).toISOString(),
    leaseExpiresAt: null,
    nonce: crypto.randomBytes(8).toString("hex"),
  };
}

export function signTenantLicense(
  t: LicenseTenant,
  opts: { machineId: string; contact: string | null; blockedReason?: string },
  privateKeyPem: string
): string {
  return signLicensePayload(buildLicensePayload(t, opts), privateKeyPem);
}
