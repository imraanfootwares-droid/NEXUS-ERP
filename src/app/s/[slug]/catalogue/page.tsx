import { unstable_cache } from "next/cache";
import { notFound } from "next/navigation";
import {
  PublicCatalogueClient,
  type PublicCatalogueItem,
} from "@/components/storefront/public-catalogue-client";
import { cataloguePriceKinds, loadProductPrices, pickPrices } from "@/lib/catalog/prices";
import { isDevPreviewAllowed } from "@/lib/dev/preview";
import { isConfigured, isDesktopMode } from "@/lib/env";
import { query, withTenantTx } from "@/lib/db";
import { deriveThumbKey, getPublicAssetUrl } from "@/lib/storage/s3-client";
import { shopTag } from "@/lib/storefront/refresh";
import { isWindowsBusinessOnWeb } from "@/lib/storefront/web-only";
import type { EnquiryChannel, StorefrontConfig } from "@/types/database";

/**
 * The page reads ?options, so it cannot be saved whole. What it reads from the
 * database is saved instead: at most one read per shop and option in five minutes.
 */
function loadShopCatalogue(slug: string, onlyNew: boolean) {
  return unstable_cache(
    async () => {
      const tRes = await query<{
        id: string;
        name: string;
        slug: string;
        status: string;
        storefront_config: StorefrontConfig | null;
        website_enabled: boolean;
        catalogue_enabled: boolean;
        enquiries_enabled: boolean;
      }>("SELECT * FROM public.resolve_public_catalogue($1)", [slug]);

      const tenant = tRes.rows[0];
      if (!tenant || tenant.status !== "active" || (!tenant.catalogue_enabled && !tenant.website_enabled)) {
        return null;
      }
      if (await isWindowsBusinessOnWeb(tenant.id)) return null;

      // Only the shop's saved choice: the address cannot ask for other prices.
      const priceKinds = cataloguePriceKinds(tenant.storefront_config);
      const showDescription = tenant.storefront_config?.show_description ?? true;

      const pRes = await query<{
        product_id: string;
        model_code: string;
        name: string;
        category: string | null;
        brand: string | null;
        description: string | null;
        is_new_arrival: boolean;
        primary_image_key: string | null;
      }>(
        "SELECT product_id, model_code, name, category, brand, description, is_new_arrival, primary_image_key FROM public.public_catalogue_products($1, $2, 'hide')",
        [tenant.id, onlyNew]
      );
      const prices = priceKinds.length
        ? await withTenantTx({ tenantId: tenant.id, isPlatformAdmin: false }, (client) =>
            loadProductPrices(client, tenant.id)
          )
        : null;

      // Cloudflare limits how long a page may take; the Windows app lists every product.
      const rows = isDesktopMode() ? pRes.rows : pRes.rows.slice(0, 150);
      const listed = rows.map((r) => ({
        ...r,
        description: showDescription ? r.description : null,
        prices: pickPrices(prices?.get(r.product_id), priceKinds),
      }));
      return { tenant, priceKinds, listed };
    },
    ["shop-catalogue-v2", slug, onlyNew ? "new" : "all"],
    { revalidate: 300, tags: [shopTag(slug)] }
  )();
}

export default async function PublicCataloguePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ new_only?: string; title?: string }>;
}) {
  if (!isConfigured.db && !isDevPreviewAllowed()) notFound();
  const { slug } = await params;
  const sp = await searchParams;

  // Only the known options reach the saved copy, so made-up addresses cannot multiply it.
  const onlyNew = sp.new_only === "1";

  const found = await loadShopCatalogue(slug, onlyNew);
  if (!found) notFound();
  const { tenant, priceKinds, listed } = found;
  const title = sp.title || `${tenant.name} — Product Catalogue`;

  const items: PublicCatalogueItem[] = listed.map((p) => ({
    product_id: p.product_id,
    model_code: p.model_code,
    name: p.name,
    category: p.category,
    brand: p.brand,
    description: p.description,
    is_new_arrival: p.is_new_arrival,
    thumb_url: p.primary_image_key ? getPublicAssetUrl(deriveThumbKey(p.primary_image_key)) : null,
    prices: p.prices,
  }));

  const wa = tenant.storefront_config?.whatsapp_number ?? "";
  const enquiryChannel: EnquiryChannel =
    tenant.storefront_config?.enquiry_channel ?? (wa ? "both" : "inbox");

  const pdfParams = new URLSearchParams({
    new_only: onlyNew ? "1" : "0",
    title,
    download: "1",
  });

  return (
    <PublicCatalogueClient
      showPrices={priceKinds.length > 0}
      slug={tenant.slug}
      tenantName={tenant.name}
      title={title}
      pdfUrl={`/api/public/catalogue/${encodeURIComponent(tenant.slug)}?${pdfParams.toString()}`}
      whatsappNumber={wa}
      enquiryChannel={enquiryChannel}
      enquiriesEnabled={tenant.enquiries_enabled}
      items={items}
    />
  );
}
