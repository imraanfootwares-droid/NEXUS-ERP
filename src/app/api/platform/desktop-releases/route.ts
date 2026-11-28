import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { isSameOriginRequest } from "@/lib/auth/crypto";
import { getServerSessionContext } from "@/lib/auth/session";
import { env } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const switchSchema = z.object({
  targetVersion: z.string().min(1).max(32),
  confirmVersion: z.string().min(1).max(32),
  mandatory: z.boolean().optional(),
  reason: z.string().max(300).optional(),
});

function getControlPlaneConfig() {
  const baseUrl = (process.env.NEXUS_UPDATE_URL || env.NEXUS_LICENSE_SERVER_URL || "").replace(/\/+$/, "");
  const adminKey = (process.env.SUPER_ADMIN_API_KEY || "").trim();
  return { baseUrl, adminKey, configured: Boolean(baseUrl && adminKey) };
}

/** Super Admin endpoint: list archived desktop releases from the Cloudflare control plane. */
export async function GET() {
  const ctx = await getServerSessionContext("platform");
  if (!ctx || !ctx.user.is_platform_admin) {
    return NextResponse.json({ error: "Super Admin access required." }, { status: 403 });
  }
  const { baseUrl, adminKey, configured } = getControlPlaneConfig();
  if (!configured) {
    return NextResponse.json({ configured: false, releases: [] });
  }
  try {
    const res = await fetch(`${baseUrl}/v1/admin/updates/releases`, {
      headers: { Authorization: `Bearer ${adminKey}` },
      cache: "no-store",
    });
    const data = await res.json();
    if (!res.ok) return NextResponse.json({ error: data.error || "Failed to load releases." }, { status: res.status });
    return NextResponse.json({ configured: true, releases: data.releases ?? [] });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not reach release server." },
      { status: 502 }
    );
  }
}

/** Super Admin endpoint: 1-click update or emergency rollback with strict exact version confirmation. */
export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request blocked." }, { status: 403 });
  }
  const ctx = await getServerSessionContext("platform");
  if (!ctx || !ctx.user.is_platform_admin) {
    return NextResponse.json({ error: "Super Admin access required." }, { status: 403 });
  }
  const { baseUrl, adminKey, configured } = getControlPlaneConfig();
  if (!configured) {
    return NextResponse.json({ error: "Remote update server is not configured." }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }
  const parsed = switchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid version switch payload." }, { status: 400 });
  }

  // Strict server-side exact version string verification (must match shown `vX.Y.Z`)
  const expected = parsed.data.targetVersion.startsWith("v")
    ? parsed.data.targetVersion
    : `v${parsed.data.targetVersion}`;
  if (parsed.data.confirmVersion.trim() !== expected) {
    return NextResponse.json(
      { error: `Confirmation mismatch. You must type "${expected}" exactly as shown.` },
      { status: 400 }
    );
  }

  const res = await fetch(`${baseUrl}/v1/admin/updates/switch`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${adminKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(parsed.data),
  });
  const data = await res.json();
  if (!res.ok) {
    return NextResponse.json({ error: data.error || "Version switch failed." }, { status: res.status });
  }
  return NextResponse.json(data);
}
