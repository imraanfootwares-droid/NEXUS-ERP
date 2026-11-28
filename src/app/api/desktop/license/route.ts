import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { isSameOriginRequest } from "@/lib/auth/crypto";
import { env, isDesktopMode } from "@/lib/env";
import {
  applySignedLicenseToken,
  getDesktopLicenseStatus,
  syncDesktopLicenseOnline,
} from "@/lib/licensing/store";
import { readCloudLink, syncWithCloud } from "@/lib/licensing/cloud-link";
import { syncLicenseTierToLocalDb } from "@/lib/licensing/sync-tier";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("redeem"),
    code: z.string().min(10).max(4096),
  }),
  z.object({
    action: z.literal("sync"),
  }),
]);

export async function GET() {
  if (!isDesktopMode()) {
    return NextResponse.json({ desktop: false, license: null }, { headers: { "Cache-Control": "no-store" } });
  }
  const license = getDesktopLicenseStatus();
  return NextResponse.json({ desktop: true, license }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  if (!isDesktopMode()) {
    return NextResponse.json({ error: "Only available in desktop mode." }, { status: 404 });
  }
  const internalHdr = request.headers.get("x-nexus-internal-secret");
  const isInternal = Boolean(internalHdr && env.AUTH_SECRET && internalHdr === env.AUTH_SECRET);
  if (!isInternal && !isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request blocked." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request parameters." }, { status: 400 });
  }

  if (parsed.data.action === "redeem") {
    const res = applySignedLicenseToken(parsed.data.code);
    if (!res.ok) {
      return NextResponse.json({ error: res.error }, { status: 400 });
    }
    await syncLicenseTierToLocalDb(res.evaluation);
    return NextResponse.json({ ok: true, license: res.evaluation });
  }

  if (readCloudLink()) {
    const cloud = await syncWithCloud();
    return NextResponse.json({
      ok: cloud.synced,
      license: cloud.evaluation,
      error: cloud.error ?? cloud.notice,
    });
  }

  const synced = await syncDesktopLicenseOnline();
  if (synced.evaluation) {
    await syncLicenseTierToLocalDb(synced.evaluation);
  }
  return NextResponse.json({
    ok: synced.synced,
    license: synced.evaluation,
    error: synced.error ?? null,
  });
}
