import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { withPlatformTx } from "@/lib/db";
import { cloudError, hashDeviceToken, readCloudRequest } from "@/lib/desktop-cloud/server";
import { isConfigured } from "@/lib/env";
import {
  ONLINE_PHOTO_MAX_BYTES,
  ONLINE_PUBLISH_GAP_SECONDS,
  onlineCatalogueSchema,
  type OnlineCatalogueStatus,
  type OnlineItem,
  type OnlinePhoto,
  type OnlinePrepareResponse,
} from "@/lib/online-catalogue/protocol";
import {
  ONLINE_SHOP_COLUMNS,
  onlineCatalogueAccess,
  readSavedCatalogue,
  type OnlineShop,
} from "@/lib/online-catalogue/server";
import { deleteObject, getPresignedUploadUrl, headObject } from "@/lib/storage/s3-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EXTENSION = { "image/jpeg": "jpg", "image/webp": "webp", "image/png": "png" } as const;
const photoKey = (tenantId: string, photo: OnlinePhoto) =>
  `public/${tenantId}/online/${photo.hash}.${EXTENSION[photo.type]}`;
const noStore = { headers: { "Cache-Control": "no-store" } };

async function removePhotos(keys: string[]) {
  if (!isConfigured.storage) return;
  for (let i = 0; i < keys.length; i += 20) {
    await Promise.all(keys.slice(i, i + 20).map((key) => deleteObject("public", key).catch(() => undefined)));
  }
}

const photoKeys = (items: OnlineItem[]) => new Set(items.flatMap((i) => (i.photoKey ? [i.photoKey] : [])));

/** The linked Windows PC publishes, checks or removes its online catalogue. */
export async function POST(request: NextRequest) {
  const read = await readCloudRequest(request, onlineCatalogueSchema);
  if ("response" in read) return read.response;
  const input = read.data;

  const found = await withPlatformTx(async (client) => {
    const res = await client.query<OnlineShop>(
      `SELECT ${ONLINE_SHOP_COLUMNS} FROM public.tenants t
       WHERE t.desktop_device_token_hash = $1 AND t.desktop_machine_id = $2 LIMIT 1`,
      [hashDeviceToken(input.deviceToken), input.machineId]
    );
    const shop = res.rows[0];
    return shop ? { shop, saved: await readSavedCatalogue(client, shop.id) } : null;
  });
  if (!found) return cloudError("This PC is not linked to an account. Please sign in again.", 401);

  const { shop, saved } = found;
  const access = onlineCatalogueAccess(shop);
  const path = `/c/${shop.slug}`;

  if (input.action === "status") {
    const body: OnlineCatalogueStatus = {
      allowed: access.allowed,
      reason: access.allowed ? null : access.reason,
      limit: access.limit,
      url: `${request.nextUrl.origin}${path}`,
      published: saved
        ? { count: Math.min(saved.items.length, access.limit), publishedAt: new Date(saved.published_at).toISOString() }
        : null,
    };
    return NextResponse.json(body, noStore);
  }

  // Removing is always possible, whatever the plan says now.
  if (input.action === "unpublish") {
    await withPlatformTx((client) =>
      client.query("DELETE FROM public.online_catalogues WHERE tenant_id = $1", [shop.id])
    );
    if (saved) await removePhotos([...photoKeys(saved.items)]);
    revalidatePath(path);
    return NextResponse.json({ ok: true }, noStore);
  }

  if (!access.allowed) return cloudError(access.reason, 403);
  const count = input.action === "prepare" ? input.photos.length : input.items.length;
  if (count > access.limit) {
    return cloudError(`Your online catalogue holds up to ${access.limit} products.`, 400);
  }
  if (saved && Date.now() - new Date(saved.published_at).getTime() < ONLINE_PUBLISH_GAP_SECONDS * 1000) {
    return cloudError("The catalogue was just published. Please wait a minute and try again.", 429);
  }
  const already = photoKeys(saved?.items ?? []);

  if (input.action === "prepare") {
    const wanted = new Map(input.photos.map((p) => [photoKey(shop.id, p), p]));
    const missing = [...wanted].filter(([key]) => !already.has(key));
    if (missing.length > 0 && !isConfigured.storage) {
      return cloudError("Photo storage is not set up on the website.", 503);
    }
    if (missing.length > 0) {
      // Photos uploaded but never published cost storage too, so only so many may wait.
      const waiting = await withPlatformTx(async (client) => {
        const res = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM public.pending_uploads
           WHERE tenant_id = $1 AND key LIKE $2 AND key <> ALL($3::text[])`,
          [shop.id, `public/${shop.id}/online/%`, missing.map(([key]) => key)]
        );
        return res.rows[0]?.cnt ?? 0;
      });
      if (waiting + missing.length > access.limit * 2) {
        return cloudError("Too many photos are waiting to be published. Please try again tomorrow.", 429);
      }
      // Uploads that are never published are swept away by the daily clean-up.
      await withPlatformTx((client) =>
        client.query(
          `INSERT INTO public.pending_uploads (tenant_id, bucket, key, expected_bytes)
           SELECT $1, 'public', u.key, u.bytes FROM unnest($2::text[], $3::int[]) AS u(key, bytes)
           ON CONFLICT (key) DO UPDATE SET expected_bytes = EXCLUDED.expected_bytes, created_at = now()`,
          [shop.id, missing.map(([key]) => key), missing.map(([, p]) => p.bytes)]
        )
      );
    }
    const body: OnlinePrepareResponse = {
      uploads: await Promise.all(
        missing.map(async ([key, p]) => ({
          hash: p.hash,
          uploadUrl: await getPresignedUploadUrl({
            kind: "public",
            key,
            contentType: p.type,
            contentLength: p.bytes,
            expiresInSeconds: 600,
          }),
        }))
      ),
    };
    return NextResponse.json(body, noStore);
  }

  const items: OnlineItem[] = input.items.map(({ photo, ...rest }) => ({
    ...rest,
    photoKey: photo ? photoKey(shop.id, photo) : null,
  }));
  const keys = photoKeys(items);
  const fresh = [...keys].filter((key) => !already.has(key));
  if (fresh.length > 0 && !isConfigured.storage) return cloudError("Photo storage is not set up on the website.", 503);
  for (let i = 0; i < fresh.length; i += 20) {
    const heads = await Promise.all(fresh.slice(i, i + 20).map((key) => headObject("public", key)));
    if (heads.some((h) => !h.exists || h.contentLength > ONLINE_PHOTO_MAX_BYTES)) {
      return cloudError("A photo did not finish uploading. Please publish again.", 400);
    }
  }

  await withPlatformTx(async (client) => {
    await client.query(
      `INSERT INTO public.online_catalogues (tenant_id, title, whatsapp, items)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (tenant_id) DO UPDATE
       SET title = EXCLUDED.title, whatsapp = EXCLUDED.whatsapp, items = EXCLUDED.items, published_at = now()`,
      [shop.id, input.title, input.whatsapp, JSON.stringify(items)]
    );
    await client.query("DELETE FROM public.pending_uploads WHERE tenant_id = $1 AND key = ANY($2::text[])", [
      shop.id,
      [...keys],
    ]);
  });
  await removePhotos([...already].filter((key) => !keys.has(key)));
  revalidatePath(path);
  return NextResponse.json({ ok: true, count: items.length, url: `${request.nextUrl.origin}${path}` }, noStore);
}
