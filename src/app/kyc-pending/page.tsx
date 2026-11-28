import { redirect } from "next/navigation";
import { KycPendingScreen } from "@/components/auth/kyc-pending-screen";
import { getServerSessionContext } from "@/lib/auth/session";
import { isDesktopMode } from "@/lib/env";
import { getDesktopLicenseStatus } from "@/lib/licensing/store";
import { formatSupportContactSummary, getPlatformSupportConfig } from "@/lib/platform/support-config";

export const dynamic = "force-dynamic";

export default async function KycPendingPage() {
  const ctx = await getServerSessionContext();
  if (!ctx) redirect("/login");
  if (!ctx.tenant) redirect("/platform");

  const kycStatus = ctx.tenant.kyc_status ?? "approved";
  if (kycStatus === "approved") {
    redirect(getDesktopLicenseStatus()?.locked ? "/license-lock" : "/dashboard");
  }

  const support = await getPlatformSupportConfig();

  return (
    <KycPendingScreen
      desktop={isDesktopMode()}
      businessName={ctx.tenant.name}
      ownerName={ctx.user.full_name}
      ownerEmail={ctx.user.email}
      kycStatus={kycStatus}
      kycPhone={ctx.tenant.kyc_phone ?? ctx.user.phone ?? null}
      kycGstin={ctx.tenant.kyc_gstin ?? null}
      kycAddress={ctx.tenant.kyc_address ?? null}
      rejectionReason={ctx.tenant.kyc_rejection_reason ?? null}
      contactLine={formatSupportContactSummary(support)}
    />
  );
}
