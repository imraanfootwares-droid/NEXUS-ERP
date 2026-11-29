import { notFound } from "next/navigation";
import { PublicCatalogueClient } from "@/components/storefront/public-catalogue-client";
import { isConfigured } from "@/lib/env";
import { loadPublicOnlineCatalogue } from "@/lib/online-catalogue/server";
import { getPublicAssetUrl } from "@/lib/storage/s3-client";

// Buyers see a saved copy for five minutes, so visits barely touch the database.
export const revalidate = 300;

// Without this a page with a [slug] is built afresh on every visit. Publishing
// and removing clear the saved copy at once.
export async function generateStaticParams() {
  return [];
}

/** The online catalogue a Windows app business published from its PC. */
export default async function OnlineCataloguePage({ params }: { params: Promise<{ slug: string }> }) {
  if (!isConfigured.db) notFound();
  const { slug } = await params;
  const found = await loadPublicOnlineCatalogue(slug);
  if (!found) notFound();
  const { shop, catalogue } = found;

  return (
    <PublicCatalogueClient
      slug={shop.slug}
      tenantName={shop.name}
      title={catalogue.title}
      pdfUrl={null}
      whatsappNumber={catalogue.whatsapp}
      // The shop works on its own PC, so buyers write to it on WhatsApp.
      enquiryChannel="whatsapp"
      enquiriesEnabled={false}
      items={catalogue.items.map((item, index) => ({
        product_id: `p${index}`,
        model_code: item.modelCode,
        name: item.name,
        category: item.category,
        brand: null,
        description: null,
        is_new_arrival: item.isNew,
        thumb_url: item.photoKey ? getPublicAssetUrl(item.photoKey) : null,
        display_price: item.price,
      }))}
    />
  );
}
