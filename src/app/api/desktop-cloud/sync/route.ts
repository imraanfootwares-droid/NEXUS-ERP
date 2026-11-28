import { NextResponse, type NextRequest } from "next/server";
import { withPlatformTx } from "@/lib/db";
import { syncSchema, type CloudCredential, type SyncResponse } from "@/lib/desktop-cloud/protocol";
import { findAcceptance, recordAcceptance } from "@/lib/legal/acceptance";
import { cloudError, hashDeviceToken, readCloudRequest } from "@/lib/desktop-cloud/server";
import {
  LICENSE_TENANT_COLUMNS,
  readSigningPrivateKey,
  signTenantLicense,
  type LicenseTenant,
} from "@/lib/platform/license-signing";
import { formatSupportContactSummary, getPlatformSupportConfig } from "@/lib/platform/support-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The Windows app's regular check-in. Delivers the Super Admin's current decision:
 * approval, plan, renewal date, extra days, block / unblock and assigned passwords.
 */
export async function POST(request: NextRequest) {
  const read = await readCloudRequest(request, syncSchema);
  if ("response" in read) return read.response;
  const input = read.data;
  const tokenHash = hashDeviceToken(input.deviceToken);
  const contact = formatSupportContactSummary(await getPlatformSupportConfig());
  const privateKey = readSigningPrivateKey();

  const result = await withPlatformTx(async (client) => {
    const res = await client.query<
      LicenseTenant & {
        desktop_machine_id: string | null;
        desktop_device_token_hash: string | null;
        kyc_rejection_reason: string | null;
      }
    >(
      `SELECT ${LICENSE_TENANT_COLUMNS}, desktop_machine_id, desktop_device_token_hash, kyc_rejection_reason
       FROM public.tenants
       WHERE desktop_device_token_hash = $1 OR desktop_revoked_token_hash = $1
       LIMIT 1
       FOR UPDATE`,
      [tokenHash]
    );
    const t = res.rows[0];
    if (!t) return { error: "This PC is not linked to an account. Please sign in again.", status: 401 };

    // A PC the Super Admin unlinked is told to lock itself.
    if (t.desktop_device_token_hash !== tokenHash) {
      const revoked: SyncResponse = {
        kycStatus: "approved",
        rejectionReason: null,
        license: privateKey
          ? signTenantLicense(
              t,
              {
                machineId: input.machineId,
                contact,
                blockedReason: "This account was moved to another PC. Please contact the administrator.",
              },
              privateKey
            )
          : null,
        contact,
        credentials: [],
        serverTimeMs: Date.now(),
        notice: null,
      };
      return { body: revoked };
    }
    if (t.desktop_machine_id !== input.machineId) {
      return { error: "This account is linked to another PC.", status: 403 };
    }

    if (input.kycUpdate && t.kyc_status === "rejected") {
      await client.query(
        `UPDATE public.tenants
         SET kyc_status = 'pending', kyc_phone = $1, kyc_gstin = $2, kyc_address = $3,
             kyc_submitted_at = now(), kyc_rejection_reason = NULL
         WHERE id = $4`,
        [
          input.kycUpdate.phone,
          input.kycUpdate.gstin?.toUpperCase() || null,
          input.kycUpdate.address,
          t.id,
        ]
      );
      t.kyc_status = "pending";
      t.kyc_rejection_reason = null;
    }

    await client.query(
      "UPDATE public.tenants SET desktop_last_seen_at = now(), desktop_app_version = COALESCE($1, desktop_app_version) WHERE id = $2",
      [input.appVersion ?? null, t.id]
    );

    if (input.acceptance && !(await findAcceptance(client, t.id, input.acceptance.version))) {
      await recordAcceptance(client, { tenantId: t.id, userId: null, via: "windows_app", ...input.acceptance });
    }

    const approved = t.kyc_status === "approved";
    const creds = await client.query<{
      email: string | null;
      username: string | null;
      password_hash: string;
      must_change_password: boolean;
      set_at: Date;
    }>(
      `SELECT email, username, password_hash, must_change_password, password_set_by_admin_at AS set_at
       FROM public.profiles
       WHERE tenant_id = $1 AND deleted_at IS NULL AND password_set_by_admin_at IS NOT NULL`,
      [t.id]
    );
    const credentials: CloudCredential[] = creds.rows.map((c) => ({
      email: c.email,
      username: c.username,
      passwordHash: c.password_hash,
      mustChangePassword: c.must_change_password,
      setAt: new Date(c.set_at).toISOString(),
    }));

    // Blocked and closed accounts still get a license: it is how the lock reaches the PC.
    const blocked = Boolean(t.access_blocked || t.deleted_at || t.status === "suspended" || t.app_channel !== "desktop");
    const issue = approved || blocked;

    const body: SyncResponse = {
      kycStatus: t.kyc_status as SyncResponse["kycStatus"],
      rejectionReason: t.kyc_rejection_reason,
      license:
        issue && privateKey
          ? signTenantLicense(t, { machineId: input.machineId, contact }, privateKey)
          : null,
      contact,
      credentials,
      serverTimeMs: Date.now(),
      notice:
        issue && !privateKey
          ? "The administrator has not finished activation setup on the server. Please contact them."
          : null,
    };
    return { body };
  });

  if ("error" in result) return cloudError(result.error as string, result.status as number);
  return NextResponse.json(result.body, { headers: { "Cache-Control": "no-store" } });
}
