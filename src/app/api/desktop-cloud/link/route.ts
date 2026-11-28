import { NextResponse, type NextRequest } from "next/server";
import { verifyPassword } from "@/lib/auth/crypto";
import { query, withPlatformTx } from "@/lib/db";
import { linkSchema, type LinkResponse } from "@/lib/desktop-cloud/protocol";
import { cloudError, hashDeviceToken, newDeviceToken, readCloudRequest } from "@/lib/desktop-cloud/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Connects a PC to an existing Windows app account (reinstall, new PC after the
 * Super Admin allowed it, or an account the Super Admin created).
 */
export async function POST(request: NextRequest) {
  const read = await readCloudRequest(request, linkSchema);
  if ("response" in read) return read.response;
  const input = read.data;

  const found = await query<{
    id: string;
    tenant_id: string | null;
    is_platform_admin: boolean;
    role: string;
    password_hash: string;
    locked_until: string | null;
    is_active: boolean;
  }>("SELECT * FROM public.auth_find_user($1, NULL)", [input.identifier]);

  const user = found.rows.length === 1 ? found.rows[0] : null;
  if (!user || !user.tenant_id || user.is_platform_admin) {
    return cloudError("Invalid email or password.", 401);
  }
  if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    return cloudError("Too many failed attempts. Please wait 15 minutes.", 429);
  }
  if (!verifyPassword(input.password, user.password_hash)) {
    await query("SELECT public.auth_record_login_attempt($1, false)", [user.id]);
    return cloudError("Invalid email or password.", 401);
  }
  if (!user.is_active || user.role !== "owner") {
    return cloudError("Only the business owner can set up the Windows app on a PC.", 403);
  }
  await query("SELECT public.auth_record_login_attempt($1, true)", [user.id]);

  const deviceToken = newDeviceToken();
  const result = await withPlatformTx(async (client) => {
    const res = await client.query<{
      name: string;
      vertical_key: LinkResponse["account"]["verticalKey"];
      app_channel: string;
      desktop_machine_id: string | null;
      desktop_machine_code: string | null;
      kyc_phone: string | null;
      kyc_gstin: string | null;
      kyc_address: string | null;
      owner_name: string;
      email: string | null;
      username: string | null;
      must_change_password: boolean;
      password_set_by_admin_at: string | null;
    }>(
      `SELECT t.name, t.vertical_key, t.app_channel, t.desktop_machine_id, t.desktop_machine_code,
              t.kyc_phone, t.kyc_gstin, t.kyc_address,
              p.full_name AS owner_name, p.email, p.username, p.must_change_password,
              p.password_set_by_admin_at::text AS password_set_by_admin_at
       FROM public.tenants t
       JOIN public.profiles p ON p.id = $2 AND p.tenant_id = t.id
       WHERE t.id = $1 AND t.deleted_at IS NULL
       FOR UPDATE OF t`,
      [user.tenant_id, user.id]
    );
    const t = res.rows[0];
    if (!t) return { error: "This account is not available.", status: 403 };
    if (t.app_channel !== "desktop") {
      return {
        error: "Your account uses the web app. Ask the administrator to switch it to the Windows app.",
        status: 403,
      };
    }
    if (!t.email) return { error: "Add an email address to this account before setting up a PC.", status: 400 };

    const sameMachine =
      !t.desktop_machine_id
        ? // A machine code typed by the Super Admin reserves the account for that PC.
          !t.desktop_machine_code || t.desktop_machine_code === input.machineCode.toUpperCase()
        : t.desktop_machine_id === input.machineId;
    if (!sameMachine) {
      return {
        error: "This account is linked to another PC. Ask the administrator to press “Allow new PC”.",
        status: 409,
      };
    }

    await client.query(
      `UPDATE public.tenants
       SET desktop_machine_id = $1, desktop_machine_code = $2, desktop_device_token_hash = $3,
           desktop_app_version = $4, desktop_last_seen_at = now()
       WHERE id = $5`,
      [input.machineId, input.machineCode.toUpperCase(), hashDeviceToken(deviceToken), input.appVersion ?? null, user.tenant_id]
    );
    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'desktop.pc_linked', 'tenant', ($1::uuid)::text, $3)`,
      [user.tenant_id, user.id, JSON.stringify({ machineCode: input.machineCode })]
    );

    const body: LinkResponse = {
      deviceToken,
      account: {
        businessName: t.name,
        verticalKey: t.vertical_key,
        ownerName: t.owner_name,
        email: t.email,
        username: t.username,
        mustChangePassword: t.must_change_password,
        phone: t.kyc_phone,
        gstin: t.kyc_gstin,
        address: t.kyc_address,
        passwordSetByAdminAt: t.password_set_by_admin_at,
      },
    };
    return { body };
  });

  if ("error" in result) return cloudError(result.error as string, result.status as number);
  return NextResponse.json(result.body, { headers: { "Cache-Control": "no-store" } });
}
