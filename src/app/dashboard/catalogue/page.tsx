import { TierLockOverlay } from "@/components/ui/kpi-grid";
import { canAccess } from "@/lib/auth/access";
import { getServerSessionContext } from "@/lib/auth/session";
import { isDesktopMode } from "@/lib/env";
import { loadShowcaseProducts } from "@/lib/storefront/showcase-products";
import { StorefrontHubClient } from "../storefront/_client";

export const dynamic = "force-dynamic";

export default async function CataloguePage() {
  const ctx = await getServerSessionContext();
  if (!ctx || !ctx.tenant) return null;

  if (!ctx.enabledFeatures.pdf_catalogue_export || !canAccess(ctx, "catalogue.export").allowed) {
    return <TierLockOverlay featureKey="pdf_catalogue_export" />;
  }

  const products = await loadShowcaseProducts(ctx.tenant.id, ctx.user.is_platform_admin);

  return (
    <div className="space-y-4">
      <div>
        <h1>PDF Catalogue</h1>
        <p className="mt-0.5 text-[12.5px] text-[#77777d]">
          {isDesktopMode()
            ? "Make branded PDF catalogues without internet, to share on WhatsApp or print."
            : "Make a branded PDF of your products to share on WhatsApp or print."}
        </p>
      </div>
      <StorefrontHubClient tenant={ctx.tenant} products={products} mode="catalogue" localOnly={isDesktopMode()} />
    </div>
  );
}
