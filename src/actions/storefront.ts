"use server";

import { revalidatePath } from "next/cache";
import { assertAccess, canAccess } from "@/lib/auth/access";
import { cleanPriceKinds } from "@/lib/catalog/prices";
import { getServerSessionContext } from "@/lib/auth/session";
import { isDevPreviewAllowed } from "@/lib/dev/preview";
import { withTenantTx } from "@/lib/db";
import { isDesktopMode, isConfigured } from "@/lib/env";
import { deleteObject, deriveThumbKey, headObject } from "@/lib/storage/s3-client";
import type { StorefrontConfig } from "@/types/database";
import { refreshShopPages } from "@/lib/storefront/refresh";

export async function updateStorefrontConfigAction(config: StorefrontConfig) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "website.manage", { isMutation: true });

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      // Only what this screen sends changes; settings saved elsewhere are kept.
      await client.query(
        "UPDATE public.tenants SET storefront_config = COALESCE(storefront_config, '{}'::jsonb) || $1::jsonb WHERE id = $2",
        [JSON.stringify(config), ctx.tenant.id]
      );
    }
  );

  refreshShopPages(ctx.tenant.slug);
  revalidatePath("/dashboard/storefront");
  revalidatePath("/dashboard/catalogue");
}

/** The details printed in the PDF catalogue. Other website settings are left as they are. */
export async function updateCatalogueSettingsAction(
  settings: Pick<
    StorefrontConfig,
    "catalogue_prices" | "whatsapp_number" | "show_sizes" | "show_brand" | "show_description" | "show_carton_info"
  >
) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "catalogue.export", { isMutation: true });
  const allowed = {
    catalogue_prices: cleanPriceKinds(settings.catalogue_prices),
    whatsapp_number: settings.whatsapp_number,
    show_sizes: settings.show_sizes,
    show_brand: settings.show_brand,
    show_description: settings.show_description,
    show_carton_info: settings.show_carton_info,
  };

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      await client.query(
        "UPDATE public.tenants SET storefront_config = COALESCE(storefront_config, '{}'::jsonb) || $1::jsonb WHERE id = $2",
        [JSON.stringify(allowed), ctx.tenant.id]
      );
    }
  );

  refreshShopPages(ctx.tenant.slug);
  revalidatePath("/dashboard/catalogue");
  revalidatePath("/dashboard/storefront");
}

export async function toggleProductWebFlagsAction(
  productId: string,
  flags: { is_published_web?: boolean; is_new_arrival?: boolean }
) {
  const ctx = await getServerSessionContext();
  // "New arrival" also drives the PDF catalogue; showing on the website needs the website.
  const catalogueOnly =
    flags.is_published_web === undefined && canAccess(ctx, "catalogue.export", { isMutation: true }).allowed;
  assertAccess(ctx, catalogueOnly ? "catalogue.export" : "website.manage", { isMutation: true });

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      await client.query(
        `UPDATE public.products
         SET is_published_web = COALESCE($1, is_published_web),
             is_new_arrival = COALESCE($2, is_new_arrival)
         WHERE id = $3 AND tenant_id = $4`,
        [flags.is_published_web ?? null, flags.is_new_arrival ?? null, productId, ctx.tenant.id]
      );
    }
  );

  refreshShopPages(ctx.tenant.slug);
  revalidatePath("/dashboard/storefront");
  revalidatePath("/dashboard/catalogue");
}

export async function confirmProductImageAction(
  productId: string,
  fullKey: string,
  replacePrimary = true,
  /** Stock has one main photo, so replacing it removes the old file from free storage. */
  removePrevious = false
) {
  const ctx = await getServerSessionContext();
  if (!ctx || !ctx.tenant) throw new Error("Unauthorized");
  if (
    !canAccess(ctx, "website.manage", { isMutation: true }).allowed &&
    !canAccess(ctx, "stock.manage", { isMutation: true }).allowed
  ) {
    assertAccess(ctx, "stock.manage", { isMutation: true });
  }

  const tenantId = ctx.tenant.id;
  const isDevDataUrl = fullKey.startsWith("data:") && isDevPreviewAllowed() && !isConfigured.storage;
  const thumbKey = deriveThumbKey(fullKey);
  let uploadedBytes = 0;

  if (!isDevDataUrl) {
    if (!fullKey.startsWith(`public/${tenantId}/products/`) || fullKey.endsWith("_thumb.webp")) {
      throw new Error("Invalid photo.");
    }
    const [fullHead, thumbHead] = await Promise.all([
      headObject("public", fullKey),
      headObject("public", thumbKey),
    ]);
    // A product must never point to a photo that did not finish uploading.
    if (!fullHead.exists || !thumbHead.exists) {
      throw new Error("Photo upload did not finish. Please try again.");
    }
    uploadedBytes = fullHead.contentLength + thumbHead.contentLength;
  } else {
    uploadedBytes = Math.round(fullKey.length * 0.75);
  }

  const orphanKey = await withTenantTx(
    { tenantId, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      const current = await client.query<{ primary_image_key: string | null; gallery_keys: string[] | null }>(
        "SELECT primary_image_key, gallery_keys FROM public.products WHERE id = $1 AND tenant_id = $2 FOR UPDATE",
        [productId, tenantId]
      );
      const product = current.rows[0];
      if (!product && !isDevDataUrl) throw new Error("Product not found.");

      // The same picture on two products is one stored file, so it is counted once.
      const alreadyStored = await client.query(
        "SELECT 1 FROM public.products WHERE tenant_id = $1 AND (primary_image_key = $2 OR $2 = ANY(gallery_keys)) LIMIT 1",
        [tenantId, fullKey]
      );
      const addedBytes = alreadyStored.rows.length > 0 ? 0 : uploadedBytes;

      const oldPrimary = product?.primary_image_key ?? null;
      const previous = removePrevious && replacePrimary && oldPrimary && oldPrimary !== fullKey ? oldPrimary : null;
      const gallery = (product?.gallery_keys ?? []).filter((key) => key !== previous && key !== fullKey);
      gallery.push(fullKey);

      await client.query(
        `UPDATE public.products
         SET primary_image_key = $1, gallery_keys = $2::text[]
         WHERE id = $3 AND tenant_id = $4`,
        [replacePrimary ? fullKey : oldPrimary ?? fullKey, gallery, productId, tenantId]
      );

      await client.query(
        `UPDATE public.tenants
         SET storage_used_bytes = storage_used_bytes + $1
         WHERE id = $2`,
        [addedBytes, tenantId]
      );

      await client.query(
        "DELETE FROM public.pending_uploads WHERE key = ANY($1::text[]) AND tenant_id = $2",
        [[fullKey, thumbKey], tenantId]
      );

      if (!previous) return null;
      const sharedElsewhere = await client.query(
        "SELECT 1 FROM public.products WHERE tenant_id = $1 AND (primary_image_key = $2 OR $2 = ANY(gallery_keys)) LIMIT 1",
        [tenantId, previous]
      );
      return sharedElsewhere.rows.length > 0 ? null : previous;
    }
  );

  // Removed only after the new photo is safely saved.
  if (orphanKey && !orphanKey.startsWith("data:") && isConfigured.storage) {
    const orphanThumb = deriveThumbKey(orphanKey);
    const [fullHead, thumbHead] = await Promise.all([
      headObject("public", orphanKey),
      headObject("public", orphanThumb),
    ]);
    await Promise.all([
      deleteObject("public", orphanKey).catch(() => undefined),
      deleteObject("public", orphanThumb).catch(() => undefined),
    ]);
    await withTenantTx({ tenantId, isPlatformAdmin: ctx.user.is_platform_admin }, (client) =>
      client.query("UPDATE public.tenants SET storage_used_bytes = GREATEST(0, storage_used_bytes - $1) WHERE id = $2", [
        fullHead.contentLength + thumbHead.contentLength,
        tenantId,
      ])
    ).catch(() => undefined);
  }

  refreshShopPages(ctx.tenant.slug);
  revalidatePath("/dashboard/storefront");
  revalidatePath("/dashboard/stock");
  revalidatePath("/dashboard/billing/new");
}

/**
 * Product photos saved as WebP by earlier versions of the web app. PDFs cannot
 * print them until the browser re-saves them as JPEG.
 */
export async function listPhotosToPrepareAction(): Promise<Array<{ productId: string; key: string }>> {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "catalogue.export");
  // The Windows app has always saved photos as JPEG.
  if (isDesktopMode() || !isConfigured.storage) return [];

  const rows = await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      const res = await client.query<{ id: string; primary_image_key: string }>(
        `SELECT id, primary_image_key FROM public.products
         WHERE tenant_id = $1 AND is_active = true AND primary_image_key LIKE 'public/%'
         ORDER BY updated_at DESC LIMIT 150`,
        [ctx.tenant.id]
      );
      return res.rows;
    }
  );
  const found: Array<{ productId: string; key: string }> = [];
  for (let i = 0; i < rows.length; i += 8) {
    await Promise.all(
      rows.slice(i, i + 8).map(async (row) => {
        const head = await headObject("public", row.primary_image_key).catch(() => null);
        if (head?.exists && head.contentType === "image/webp") {
          found.push({ productId: row.id, key: row.primary_image_key });
        }
      })
    );
  }
  return found;
}

export async function removeProductImageAction(productId: string, fullKey: string) {
  const ctx = await getServerSessionContext();
  if (!ctx || !ctx.tenant) throw new Error("Unauthorized");
  if (!fullKey.startsWith("data:") && !fullKey.startsWith(`public/${ctx.tenant.id}/products/`)) {
    throw new Error("Invalid photo.");
  }
  if (
    !canAccess(ctx, "website.manage", { isMutation: true }).allowed &&
    !canAccess(ctx, "stock.manage", { isMutation: true }).allowed
  ) {
    assertAccess(ctx, "stock.manage", { isMutation: true });
  }

  const isDevDataUrl = fullKey.startsWith("data:");
  const thumbKey = deriveThumbKey(fullKey);
  let removedBytes = 0;

  // The same picture on two products is one stored file, so another product may still need it.
  const shared = await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      const res = await client.query(
        "SELECT 1 FROM public.products WHERE tenant_id = $1 AND id <> $2 AND (primary_image_key = $3 OR $3 = ANY(gallery_keys)) LIMIT 1",
        [ctx.tenant!.id, productId, fullKey]
      );
      return res.rows.length > 0;
    }
  );

  if (!shared && !isDevDataUrl && isConfigured.storage) {
    const [fullHead, thumbHead] = await Promise.all([
      headObject("public", fullKey).catch(() => ({ exists: false, contentLength: 0 })),
      headObject("public", thumbKey).catch(() => ({ exists: false, contentLength: 0 })),
    ]);
    removedBytes = fullHead.contentLength + thumbHead.contentLength;

    await Promise.all([
      deleteObject("public", fullKey).catch(() => undefined),
      deleteObject("public", thumbKey).catch(() => undefined),
    ]);
  }

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      await client.query(
        `UPDATE public.products
         SET gallery_keys = array_remove(gallery_keys, $1),
             primary_image_key = CASE WHEN primary_image_key = $1 THEN NULL ELSE primary_image_key END
         WHERE id = $2 AND tenant_id = $3`,
        [fullKey, productId, ctx.tenant!.id]
      );
      await client.query(
        "UPDATE public.tenants SET storage_used_bytes = GREATEST(0, storage_used_bytes - $1) WHERE id = $2",
        [removedBytes, ctx.tenant!.id]
      );
    }
  );

  refreshShopPages(ctx.tenant.slug);
  revalidatePath("/dashboard/storefront");
  revalidatePath("/dashboard/stock");
  revalidatePath("/dashboard/billing/new");
}

/** Standalone Quick Catalogue Item creator (supports Tier 1 + Tier 4 override without Stock module). */
export async function createQuickCatalogueItemAction(input: {
  modelCode: string;
  name: string;
  category?: string;
  retailPrice: number;
  wholesalePrice: number;
  description?: string;
}) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "website.manage", { isMutation: true });

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      const pRes = await client.query<{ id: string }>(
        `INSERT INTO public.products (tenant_id, model_code, name, category, description, is_published_web, is_new_arrival)
         VALUES ($1, $2, $3, $4, $5, true, true) RETURNING id`,
        [ctx.tenant.id, input.modelCode.trim().toUpperCase(), input.name.trim(), input.category || null, input.description || null]
      );
      await client.query(
        `INSERT INTO public.product_variants (tenant_id, product_id, sku, mrp, selling_price, wholesale_price)
         VALUES ($1, $2, $3, $4, $4, $5)`,
        [ctx.tenant.id, pRes.rows[0].id, input.modelCode.trim().toUpperCase(), input.retailPrice, input.wholesalePrice]
      );
    }
  );

  refreshShopPages(ctx.tenant.slug);
  revalidatePath("/dashboard/storefront");
  revalidatePath("/dashboard/catalogue");
}
