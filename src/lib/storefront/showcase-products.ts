import { withTenantTx } from "@/lib/db";
import { deriveThumbKey, getPublicAssetUrl } from "@/lib/storage/s3-client";

/** Products listed on the Website and PDF Catalogue tabs. */
export async function loadShowcaseProducts(tenantId: string, isPlatformAdmin: boolean) {
  return withTenantTx(
    { tenantId, isPlatformAdmin },
    async (client) => {
      const res = await client.query<{
        id: string;
        model_code: string;
        name: string;
        category: string | null;
        brand: string | null;
        is_published_web: boolean;
        is_new_arrival: boolean;
        primary_image_key: string | null;
        gallery_keys: string[];
        retail_price: string | null;
        wholesale_price: string | null;
        variant_count: number;
      }>(
        `SELECT p.id, p.model_code, p.name, p.category, p.brand,
                p.is_published_web, p.is_new_arrival, p.primary_image_key, p.gallery_keys,
                MIN(pv.selling_price)::text AS retail_price,
                MIN(pv.wholesale_price)::text AS wholesale_price,
                COUNT(pv.id)::int AS variant_count
         FROM public.products p
         LEFT JOIN public.product_variants pv ON pv.product_id = p.id AND pv.is_active = true
         WHERE p.tenant_id = $1 AND p.is_active = true
         GROUP BY p.id
         ORDER BY p.is_published_web DESC, p.is_new_arrival DESC, p.updated_at DESC`,
        [tenantId]
      );
      return res.rows.map((p) => ({
        id: p.id,
        model_code: p.model_code,
        name: p.name,
        category: p.category,
        brand: p.brand,
        is_published_web: p.is_published_web,
        is_new_arrival: p.is_new_arrival,
        retail_price: Number(p.retail_price || 0),
        wholesale_price: Number(p.wholesale_price || 0),
        variant_count: p.variant_count,
        gallery_urls: (p.gallery_keys ?? []).map((k) => ({
          key: k,
          thumbUrl: getPublicAssetUrl(deriveThumbKey(k)),
        })),
      }));
    }
  );
}
