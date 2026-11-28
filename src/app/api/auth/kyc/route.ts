import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { isSameOriginRequest } from "@/lib/auth/crypto";
import { getServerSessionContext } from "@/lib/auth/session";
import { withPlatformTx } from "@/lib/db";
import { isConfigured, isDesktopMode } from "@/lib/env";
import { readCloudLink, syncWithCloud } from "@/lib/licensing/cloud-link";
import { formatSupportContactSummary, getPlatformSupportConfig } from "@/lib/platform/support-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const resubmitSchema = z.object({
  phone: z.string().trim().min(8).max(30),
  gstin: z.string().trim().max(30).optional(),
  address: z.string().trim().min(3).max(300),
});

export async function GET() {
  const ctx = await getServerSessionContext();
  if (!ctx || !ctx.tenant) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const support = await getPlatformSupportConfig();
  const noStore = { headers: { "Cache-Control": "no-store" } };

  // In the Windows app the decision is made on the web, so ask the server first.
  if (isDesktopMode() && readCloudLink()) {
    const cloud = await syncWithCloud();
    const ready = cloud.kycStatus === "approved" && Boolean(cloud.evaluation && !cloud.evaluation.locked);
    const blocked = Boolean(cloud.evaluation?.locked && cloud.evaluation.reason !== "no_license");
    return NextResponse.json(
      {
        kycStatus: cloud.kycStatus === "approved" && !ready ? "pending" : cloud.kycStatus ?? "pending",
        blocked,
        rejectionReason: (await readRejectionReason(ctx.tenant.id)) ?? null,
        contactLine: readCloudLink()?.contact ?? formatSupportContactSummary(support),
        notice: cloud.error ?? cloud.notice,
      },
      noStore
    );
  }

  return NextResponse.json(
    {
      kycStatus: ctx.tenant.kyc_status ?? "approved",
      rejectionReason: ctx.tenant.kyc_rejection_reason ?? null,
      contactLine: formatSupportContactSummary(support),
    },
    noStore
  );
}

async function readRejectionReason(tenantId: string): Promise<string | null> {
  return withPlatformTx(async (client) => {
    const res = await client.query<{ kyc_rejection_reason: string | null }>(
      "SELECT kyc_rejection_reason FROM public.tenants WHERE id = $1",
      [tenantId]
    );
    return res.rows[0]?.kyc_rejection_reason ?? null;
  });
}

/** Allows a rejected self-signup owner to update their KYC details and resubmit for Super Admin approval. */
export async function PATCH(request: NextRequest) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request blocked." }, { status: 403 });
  }
  if (!isConfigured.db) {
    return NextResponse.json({ error: "Database is not configured." }, { status: 503 });
  }
  const ctx = await getServerSessionContext();
  if (!ctx || !ctx.tenant) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (ctx.tenant.kyc_status === "approved") {
    return NextResponse.json({ ok: true, kycStatus: "approved" });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }
  const parsed = resubmitSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Please enter valid KYC details." },
      { status: 400 }
    );
  }

  if (isDesktopMode() && readCloudLink()) {
    const cloud = await syncWithCloud({
      phone: parsed.data.phone,
      gstin: parsed.data.gstin || undefined,
      address: parsed.data.address,
    });
    if (cloud.error) {
      return NextResponse.json({ error: cloud.error }, { status: 503 });
    }
  }

  await withPlatformTx(async (client) => {
    await client.query(
      `UPDATE public.tenants
       SET kyc_status = 'pending',
           kyc_phone = $1,
           kyc_gstin = $2,
           kyc_address = $3,
           kyc_submitted_at = now(),
           kyc_rejection_reason = NULL
       WHERE id = $4`,
      [
        parsed.data.phone.trim(),
        parsed.data.gstin?.trim().toUpperCase() || null,
        parsed.data.address.trim(),
        ctx.tenant!.id,
      ]
    );
    await client.query(
      "UPDATE public.profiles SET phone = $1 WHERE id = $2",
      [parsed.data.phone.trim(), ctx.user.id]
    );
  });

  return NextResponse.json({
    ok: true,
    kycStatus: "pending",
    message: "KYC details resubmitted for Super Admin review.",
  });
}
