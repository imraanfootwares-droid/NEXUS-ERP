import React from "react";
import { redirect } from "next/navigation";
import { LicenseLockScreen } from "@/components/licensing/license-lock-screen";
import { isDesktopMode } from "@/lib/env";
import { localTenantExists } from "@/lib/licensing/cloud-link";
import { readCloudLink } from "@/lib/licensing/cloud-link-file";
import { getDesktopLicenseStatus } from "@/lib/licensing/store";

export const dynamic = "force-dynamic";

export default async function LicenseLockPage({
  searchParams,
}: {
  searchParams: Promise<{ key?: string }>;
}) {
  if (!isDesktopMode()) {
    redirect("/dashboard");
  }
  const status = getDesktopLicenseStatus();
  if (!status) {
    redirect("/dashboard");
  }
  const link = readCloudLink();
  // "?key" means they chose to type an activation key (no internet).
  const wantsKey = Boolean((await searchParams).key);
  if (!wantsKey && status.reason === "no_license" && link && link.kycStatus !== "approved") {
    redirect("/kyc-pending");
  }
  // A PC with no business yet goes on to create it after the key is accepted.
  const hasAccount = await localTenantExists().catch(() => true);
  return (
    <LicenseLockScreen
      hasAccount={hasAccount}
      initial={link?.contact && !status.contact ? { ...status, contact: link.contact } : status}
      notice={link?.notice ?? null}
    />
  );
}
