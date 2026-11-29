import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { OnlineCataloguePanel } from "@/components/storefront/online-catalogue-panel";
import { TierLockOverlay } from "@/components/ui/kpi-grid";
import { canAccess } from "@/lib/auth/access";
import { getServerSessionContext } from "@/lib/auth/session";
import { isDesktopMode } from "@/lib/env";
import { loadShowcaseProducts } from "@/lib/storefront/showcase-products";
import { StorefrontHubClient } from "./_client";

export const dynamic = "force-dynamic";

export default async function StorefrontManagePage() {
  const ctx = await getServerSessionContext();
  if (!ctx || !ctx.tenant) return null;

  if (!ctx.enabledFeatures.public_website_cms || !canAccess(ctx, "website.manage").allowed) {
    return <TierLockOverlay featureKey="public_website_cms" />;
  }

  const products = await loadShowcaseProducts(ctx.tenant.id, ctx.user.is_platform_admin);

  // The Windows app has no website of its own: it can publish a capped catalogue.
  if (isDesktopMode()) {
    return (
      <div className="space-y-4">
        <div>
          <h1>Online Catalogue</h1>
          <p className="mt-0.5 text-[12.5px] text-[#77777d]">
            Choose products and publish them as a web page buyers can open on any phone. Needs internet.
          </p>
        </div>
        <OnlineCataloguePanel tenant={ctx.tenant} products={products} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1>Website</h1>
          <p className="mt-0.5 text-[12.5px] text-[#77777d]">
            Turn on your online product website and share it on WhatsApp.
          </p>
        </div>
        <Link
          href={`/s/${ctx.tenant.slug}`}
          target="_blank"
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#171717] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#2a2a2a]"
        >
          Open Live Website <ExternalLink className="h-3.5 w-3.5" />
        </Link>
      </div>

      <StorefrontHubClient tenant={ctx.tenant} products={products} mode="website" />
    </div>
  );
}
