import { NextResponse, type NextRequest } from "next/server";
import { hashPassword } from "@/lib/auth/crypto";
import { TIER_META } from "@/lib/constants/saas";
import { withPlatformTx } from "@/lib/db";
import { registerSchema, type RegisterResponse } from "@/lib/desktop-cloud/protocol";
import { cloudError, hashDeviceToken, newDeviceToken, readCloudRequest } from "@/lib/desktop-cloud/server";
import { recordAcceptance } from "@/lib/legal/acceptance";
import { provisionSignupWorkspace } from "@/lib/tenants/provision-signup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_PENDING_PER_PC = 3;

/** A new Windows app sign-up. Creates the business here so the Super Admin can approve it. */
export async function POST(request: NextRequest) {
  const read = await readCloudRequest(request, registerSchema);
  if ("response" in read) return read.response;
  const input = read.data;
  if (input.phone.replace(/\D/g, "").length < 8) {
    return cloudError("Please enter a valid Phone / WhatsApp number for verification.", 400);
  }

  const deviceToken = newDeviceToken();
  const passwordHash = hashPassword(input.password);
  const meta = TIER_META.tier_1;

  try {
    await withPlatformTx(async (client) => {
      const pending = await client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.tenants
         WHERE desktop_machine_id = $1 AND kyc_status <> 'approved' AND deleted_at IS NULL`,
        [input.machineId]
      );
      if (Number(pending.rows[0]?.cnt ?? 0) >= MAX_PENDING_PER_PC) {
        throw new Error("This PC already has sign-ups waiting for approval. Please contact the administrator.");
      }

      const { tenantId } = await provisionSignupWorkspace(client, {
        businessName: input.businessName,
        verticalKey: input.verticalKey,
        ownerName: input.fullName,
        email: input.email,
        passwordHash,
        phone: input.phone,
        gstin: input.gstin?.toUpperCase() || null,
        address: input.address || null,
        appChannel: "desktop",
        kycStatus: "pending",
        tier: "tier_1",
        featureOverrides: {},
        maxUsers: meta.maxUsers,
        maxBranches: meta.maxBranches,
        maxStorageMb: 250,
      });

      await client.query(
        `UPDATE public.tenants
         SET desktop_machine_id = $1, desktop_machine_code = $2, desktop_device_token_hash = $3,
             desktop_app_version = $4, desktop_last_seen_at = now()
         WHERE id = $5`,
        [input.machineId, input.machineCode.toUpperCase(), hashDeviceToken(deviceToken), input.appVersion ?? null, tenantId]
      );

      await client.query(
        `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, NULL, 'desktop.signup', 'tenant', ($1::uuid)::text, $2)`,
        [tenantId, JSON.stringify({ machineCode: input.machineCode, appVersion: input.appVersion ?? null })]
      );
      if (input.acceptedTerms) {
        await recordAcceptance(client, {
          tenantId,
          userId: null,
          via: "windows_app",
          version: input.acceptedTerms,
          ip: request.headers.get("cf-connecting-ip"),
        });
      }
    });
  } catch (err) {
    return cloudError(err instanceof Error ? err.message : "Sign-up failed.", 400);
  }

  const body: RegisterResponse = { deviceToken };
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}
