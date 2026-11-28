import { NextResponse } from "next/server";
import { isDesktopMode } from "@/lib/env";
import { getDesktopLicenseStatus } from "@/lib/licensing/store";
import { getPlatformSupportConfig, formatSupportContactSummary } from "@/lib/platform/support-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public non-sensitive support contact + desktop Machine Code for Login / Forgot Password screens. */
export async function GET() {
  const desktop = isDesktopMode();
  const desktopLic = desktop ? getDesktopLicenseStatus() : null;
  const cfg = await getPlatformSupportConfig();

  // In Desktop mode, prefer the Super Admin contact embedded inside the signed license if DB support_phone is blank
  const contactLine =
    formatSupportContactSummary(cfg) ||
    desktopLic?.contact ||
    null;

  return NextResponse.json(
    {
      desktop,
      machineCode: desktopLic?.machineCode ?? null,
      support: cfg,
      contactLine,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
