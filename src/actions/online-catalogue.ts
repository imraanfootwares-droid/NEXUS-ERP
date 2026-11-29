"use server";

import { createHash } from "crypto";
import { revalidatePath } from "next/cache";
import { assertAccess } from "@/lib/auth/access";
import {
  cleanPriceKinds,
  enquiryPrice,
  loadProductPrices,
  pickPrices,
  type CataloguePriceKind,
} from "@/lib/catalog/prices";
import { getServerSessionContext } from "@/lib/auth/session";
import { withTenantTx } from "@/lib/db";
import { isDesktopMode } from "@/lib/env";
import { CloudRequestError, getCloudBaseUrl, onlineCatalogueCloud } from "@/lib/licensing/cloud-link";
import {
  ONLINE_DESCRIPTION_MAX,
  ONLINE_PHOTO_MAX_BYTES,
  type OnlineCatalogueStatus,
  type OnlineItemInput,
  type OnlinePhoto,
  type OnlinePrepareResponse,
} from "@/lib/online-catalogue/protocol";
import { deriveThumbKey, readObject } from "@/lib/storage/s3-client";

/** The Windows app's side of the online catalogue: reads this PC and sends a copy to the website. */

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

async function owner(isMutation: boolean) {
  if (!isDesktopMode()) throw new Error("Available in the Windows app only.");
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "website.manage", { isMutation });
  return ctx;
}

// Production builds hide thrown messages, so reasons are returned to the screen.
async function answer<T extends object>(work: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, ...(await work()) };
  } catch (err) {
    if (String((err as { digest?: unknown })?.digest ?? "").startsWith("NEXT_")) throw err;
    if (err instanceof CloudRequestError) return { ok: false, error: err.message };
    console.error("[online-catalogue]", err);
    const message = err instanceof Error ? err.message : "";
    return {
      ok: false,
      error: message.startsWith("ACCESS_DENIED")
        ? "You do not have permission to change the online catalogue."
        : message || "Something went wrong. Please try again.",
    };
  }
}

export async function getOnlineCatalogueStatusAction() {
  return answer(async () => {
    await owner(false);
    if (!getCloudBaseUrl()) throw new Error("This app is not connected to a Nexus ERP website.");
    return { status: await onlineCatalogueCloud<OnlineCatalogueStatus>({ action: "status" }) };
  });
}

export async function unpublishOnlineCatalogueAction() {
  return answer(async () => {
    await owner(true);
    await onlineCatalogueCloud({ action: "unpublish" });
    return {};
  });
}

function imageType(bytes: Uint8Array): OnlinePhoto["type"] | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57) return "image/webp";
  return null;
}

/** The small copy of a product photo, or null when there is none small enough. */
async function smallPhoto(key: string | null): Promise<{ photo: OnlinePhoto; bytes: Uint8Array } | null> {
  if (!key || key.startsWith("data:") || key.startsWith("http")) return null;
  for (const candidate of [deriveThumbKey(key), key]) {
    const bytes = await readObject("public", candidate);
    const type = bytes ? imageType(bytes) : null;
    if (bytes && type && bytes.length <= ONLINE_PHOTO_MAX_BYTES) {
      const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
      return { photo: { hash, type, bytes: bytes.length }, bytes };
    }
  }
  return null;
}

export async function publishOnlineCatalogueAction(input: {
  title: string;
  whatsapp: string;
  /** Empty: photos and descriptions only. */
  prices: CataloguePriceKind[];
  showDescription: boolean;
}) {
  return answer(async () => {
    const ctx = await owner(true);
    const whatsapp = input.whatsapp.replace(/\D/g, "");
    if (whatsapp.length < 8) throw new Error("Enter the WhatsApp number buyers should message.");
    const title = input.title.trim().slice(0, 120) || `${ctx.tenant.name} — Catalogue`;
    const priceKinds = cleanPriceKinds(input.prices);
    const showDescription = input.showDescription !== false;

    const status = await onlineCatalogueCloud<OnlineCatalogueStatus>({ action: "status" });
    if (!status.allowed) throw new Error(status.reason ?? "The online catalogue is not available.");

    const { rows, prices } = await withTenantTx(
      { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
      async (client) => {
        // Remembered for next time.
        await client.query(
          "UPDATE public.tenants SET storefront_config = COALESCE(storefront_config, '{}'::jsonb) || $1::jsonb WHERE id = $2",
          [
            JSON.stringify({
              whatsapp_number: whatsapp,
              online_prices: priceKinds,
              show_description: showDescription,
              online_title: title,
            }),
            ctx.tenant.id,
          ]
        );
        const res = await client.query<{
          id: string;
          description: string | null;
          name: string;
          model_code: string;
          category: string | null;
          is_new_arrival: boolean;
          image_key: string | null;
        }>(
          `SELECT p.id, p.name, p.model_code, p.category, p.description, p.is_new_arrival,
                  COALESCE(p.primary_image_key, p.gallery_keys[1]) AS image_key
           FROM public.products p
           WHERE p.tenant_id = $1 AND p.is_active = true AND p.is_published_web = true
           ORDER BY p.is_new_arrival DESC, p.name, p.model_code`,
          [ctx.tenant.id]
        );
        return { rows: res.rows, prices: await loadProductPrices(client, ctx.tenant.id) };
      }
    );
    if (rows.length === 0) throw new Error("Switch on at least one product to show online.");
    if (rows.length > status.limit) {
      throw new Error(`You switched on ${rows.length} products. Your online catalogue holds up to ${status.limit}.`);
    }

    // One photo at a time keeps memory small on a modest shop PC.
    const photos = new Map<string, { photo: OnlinePhoto; bytes: Uint8Array }>();
    const items: OnlineItemInput[] = [];
    for (const row of rows) {
      const found = await smallPhoto(row.image_key);
      if (found) photos.set(found.photo.hash, found);
      const shown = pickPrices(prices.get(row.id), priceKinds);
      items.push({
        name: row.name.slice(0, 160),
        modelCode: (row.model_code ?? "").slice(0, 80),
        category: row.category?.slice(0, 80) ?? null,
        price: enquiryPrice(shown)?.amount ?? null,
        prices: shown,
        description: showDescription ? row.description?.trim().slice(0, ONLINE_DESCRIPTION_MAX) || null : null,
        isNew: row.is_new_arrival,
        photo: found?.photo ?? null,
      });
    }

    const { uploads } = await onlineCatalogueCloud<OnlinePrepareResponse>({
      action: "prepare",
      photos: [...photos.values()].map((p) => p.photo),
    });
    for (let i = 0; i < uploads.length; i += 4) {
      await Promise.all(
        uploads.slice(i, i + 4).map(async (upload) => {
          const found = photos.get(upload.hash);
          if (!found) return;
          const res = await fetch(upload.uploadUrl, {
            method: "PUT",
            headers: { "Content-Type": found.photo.type, "Cache-Control": "public, max-age=31536000, immutable" },
            body: new Uint8Array(found.bytes),
            signal: AbortSignal.timeout(60_000),
          }).catch(() => null);
          if (!res?.ok) throw new Error("A photo could not be uploaded. Check the internet and publish again.");
        })
      );
    }

    const done = await onlineCatalogueCloud<{ count: number; url: string }>({
      action: "publish",
      title,
      whatsapp,
      items,
    });
    revalidatePath("/dashboard/storefront");
    return { count: done.count, url: done.url, withoutPhoto: items.filter((i) => !i.photo).length };
  });
}
