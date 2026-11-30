import { TIER_META } from "@/lib/constants/saas";
import { withPlatformTx } from "@/lib/db";
import type {
  CloudAccount,
  CloudCredential,
  LinkResponse,
  RegisterRequest,
  RegisterResponse,
  SyncRequest,
  SyncResponse,
} from "@/lib/desktop-cloud/protocol";
import { env, isDesktopMode } from "@/lib/env";
import { findAcceptance } from "@/lib/legal/acceptance";
import { LEGAL_VERSION } from "@/lib/legal/operator";
import { readCloudLink, writeCloudLink } from "@/lib/licensing/cloud-link-file";
import { formatMachineCode, getMachineId } from "@/lib/licensing/machine-id";
import { applySignedLicenseToken, getDesktopLicenseStatus } from "@/lib/licensing/store";
import { syncLicenseTierToLocalDb } from "@/lib/licensing/sync-tier";
import type { LicenseEvaluation } from "@/lib/licensing/types";
import { provisionSignupWorkspace } from "@/lib/tenants/provision-signup";

/** Runs inside the Windows app: keeps this PC in step with the Super Admin on the web. */

export { readCloudLink, writeCloudLink };

export class CloudRequestError extends Error {
  constructor(
    message: string,
    readonly offline: boolean,
    readonly status: number = 0
  ) {
    super(message);
    this.name = "CloudRequestError";
  }
}

/** The web app address built into the installer. HTTPS only, except for local testing. */
export function getCloudBaseUrl(): string | null {
  const raw = (env.NEXUS_CLOUD_URL || "").trim().replace(/\/+$/, "");
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
    return raw;
  } catch {
    return null;
  }
}

function machineFields() {
  const machineId = getMachineId();
  return {
    machineId,
    machineCode: formatMachineCode(machineId),
    appVersion: process.env.NEXUS_APP_VERSION || undefined,
  };
}

async function callCloud<T>(route: "register" | "link" | "sync" | "catalogue", body: unknown): Promise<T> {
  const base = getCloudBaseUrl();
  if (!base) throw new CloudRequestError("This app is not connected to a Nexus ERP server.", true);
  let res: Response;
  try {
    res = await fetch(`${base}/api/desktop-cloud/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new CloudRequestError("No internet connection. Please connect and try again.", true);
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) {
    throw new CloudRequestError(
      data?.error || `The Nexus ERP server could not complete this (HTTP ${res.status}).`,
      res.status >= 500 || !data,
      res.status
    );
  }
  return data;
}

export async function registerWithCloud(
  input: Omit<RegisterRequest, "machineId" | "machineCode" | "appVersion">
): Promise<void> {
  const data = await callCloud<RegisterResponse>("register", { ...input, ...machineFields() });
  writeCloudLink({
    deviceToken: data.deviceToken,
    email: input.email.trim().toLowerCase(),
    kycStatus: "pending",
    contact: null,
    notice: null,
    lastCheckedAt: new Date().toISOString(),
  });
}

export async function linkWithCloud(identifier: string, password: string): Promise<CloudAccount> {
  const data = await callCloud<LinkResponse>("link", { identifier, password, ...machineFields() });
  writeCloudLink({
    deviceToken: data.deviceToken,
    email: data.account.email.toLowerCase(),
    kycStatus: "pending",
    contact: null,
    notice: null,
    lastCheckedAt: null,
  });
  return data.account;
}

/** Publishes, checks or removes this shop's online catalogue on the website. */
export async function onlineCatalogueCloud<T>(body: Record<string, unknown>): Promise<T> {
  const link = readCloudLink();
  if (!link) {
    throw new CloudRequestError(
      "This PC is not linked to a website account yet. Sign out, then sign in once as the owner while the internet is on.",
      true
    );
  }
  return callCloud<T>("catalogue", { ...body, ...machineFields(), deviceToken: link.deviceToken });
}

export async function localTenantExists(): Promise<boolean> {
  return withPlatformTx(async (client) => {
    const res = await client.query("SELECT 1 FROM public.tenants LIMIT 1");
    return res.rows.length > 0;
  });
}

/** Creates the local copy of a web account the first time its owner signs in on this PC. */
export async function provisionLocalAccount(account: CloudAccount, passwordHash: string): Promise<void> {
  const lic = getDesktopLicenseStatus();
  const tier = lic && !lic.locked ? lic.tier : "tier_1";
  const meta = TIER_META[tier];
  await withPlatformTx(async (client) => {
    const { userId } = await provisionSignupWorkspace(client, {
      businessName: account.businessName,
      verticalKey: account.verticalKey,
      ownerName: account.ownerName,
      email: account.email,
      passwordHash,
      phone: account.phone,
      gstin: account.gstin,
      address: account.address,
      appChannel: "desktop",
      kycStatus: readCloudLink()?.kycStatus === "approved" ? "approved" : "pending",
      tier,
      featureOverrides: lic?.featureOverrides ?? {},
      maxUsers: lic?.maxUsers ?? meta.maxUsers,
      maxBranches: lic?.maxBranches ?? meta.maxBranches,
      maxStorageMb: lic?.maxStorageMb ?? 1024,
    });
    await client.query(
      `UPDATE public.profiles
       SET password_set_by_admin_at = $1, username = $2, must_change_password = $3
       WHERE id = $4`,
      [account.passwordSetByAdminAt, account.username ?? null, Boolean(account.mustChangePassword), userId]
    );
  });
}

let nextLinkAttemptAt = 0;

/**
 * Connects a PC that already has a local account (activated offline, or set up by
 * an older version) to its web account, so renewals, blocks and passwords reach
 * it. Called after a correct owner sign-in. It never blocks that sign-in, and it
 * waits between failed tries so the web account is not locked by repeats.
 */
export async function linkExistingAccount(email: string, password: string): Promise<boolean> {
  if (!isDesktopMode() || !getCloudBaseUrl() || readCloudLink() || Date.now() < nextLinkAttemptAt) return false;
  try {
    await linkWithCloud(email, password);
  } catch (err) {
    const offline = err instanceof CloudRequestError && err.offline;
    nextLinkAttemptAt = Date.now() + (offline ? 10 * 60_000 : 6 * 3_600_000);
    return false;
  }
  await syncWithCloud();
  return true;
}

async function applyLocalDecision(data: SyncResponse): Promise<void> {
  await withPlatformTx(async (client) => {
    await client.query(
      `UPDATE public.tenants
       SET kyc_status = $1, kyc_rejection_reason = $2
       WHERE app_channel = 'desktop' OR kyc_status <> 'approved'`,
      [data.kycStatus, data.rejectionReason]
    );
    for (const cred of data.credentials as CloudCredential[]) {
      await client.query(
        `UPDATE public.profiles
         SET password_hash = $1, must_change_password = $2, password_set_by_admin_at = $3::timestamptz,
             session_version = session_version + 1, failed_login_count = 0, locked_until = NULL
         WHERE tenant_id IS NOT NULL
           AND (($4::text IS NOT NULL AND LOWER(email) = LOWER($4))
             OR ($5::text IS NOT NULL AND LOWER(username) = LOWER($5)))
           AND (password_set_by_admin_at IS NULL OR password_set_by_admin_at < $3::timestamptz)`,
        [cred.passwordHash, cred.mustChangePassword, cred.setAt, cred.email, cred.username]
      );
    }
  });
}

export interface CloudSyncResult {
  synced: boolean;
  evaluation: LicenseEvaluation | null;
  kycStatus: SyncResponse["kycStatus"] | null;
  notice: string | null;
  error: string | null;
}

/** The agreement given on this PC, if any, so the web app can keep a copy. */
async function readLocalAcceptance(): Promise<SyncRequest["acceptance"]> {
  try {
    return await withPlatformTx(async (client) => {
      const tenant = await client.query<{ id: string }>("SELECT id FROM public.tenants LIMIT 1");
      if (!tenant.rows[0]) return undefined;
      const found = await findAcceptance(client, tenant.rows[0].id);
      return found ? { version: LEGAL_VERSION, acceptedAt: found.acceptedAt.slice(0, 40) } : undefined;
    });
  } catch {
    return undefined;
  }
}

/** Fetches the Super Admin's latest decision and applies it on this PC. */
export async function syncWithCloud(
  kycUpdate?: SyncRequest["kycUpdate"]
): Promise<CloudSyncResult> {
  const current = getDesktopLicenseStatus();
  const link = isDesktopMode() ? readCloudLink() : null;
  const fail = (error: string): CloudSyncResult => ({
    synced: false,
    evaluation: current,
    kycStatus: link?.kycStatus ?? null,
    notice: link?.notice ?? null,
    error,
  });
  if (!current || !link) return fail("Sign in once with your account to connect this PC.");

  let data: SyncResponse;
  try {
    data = await callCloud<SyncResponse>("sync", {
      ...machineFields(),
      deviceToken: link.deviceToken,
      kycUpdate,
      acceptance: await readLocalAcceptance(),
    });
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Could not check with the server.");
  }

  let evaluation: LicenseEvaluation | null = current;
  let licenseError: string | null = null;
  if (data.license) {
    const applied = applySignedLicenseToken(data.license, {
      serverTimeMs: data.serverTimeMs,
      skipNonceCheck: true,
    });
    if (applied.ok) {
      evaluation = applied.evaluation;
    } else {
      licenseError = "The server's activation key does not match this app. Please contact the administrator.";
    }
  }

  writeCloudLink({
    ...link,
    kycStatus: data.kycStatus,
    contact: data.contact,
    notice: licenseError ?? data.notice,
    lastCheckedAt: new Date().toISOString(),
  });

  try {
    await applyLocalDecision(data);
    if (evaluation) await syncLicenseTierToLocalDb(evaluation);
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Could not update this PC.");
  }

  return {
    synced: !licenseError,
    evaluation,
    kycStatus: data.kycStatus,
    notice: licenseError ?? data.notice,
    error: licenseError,
  };
}
