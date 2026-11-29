import type { PoolClient } from "pg";
import { isFeatureEnabled } from "@/lib/auth/access";
import { withPlatformTx } from "@/lib/db";
import type { OnlineItem } from "@/lib/online-catalogue/protocol";
import { DESKTOP_AUTO_GRACE_DAYS, dueDateEndIso } from "@/lib/platform/customer-state";
import type { FeatureKey, TierKey } from "@/lib/constants/saas";

/** Runs on the website only: who may show an online catalogue, and what is in it. */

export const ONLINE_SHOP_COLUMNS = `t.id, t.name, t.slug, t.tier, t.feature_overrides, t.status, t.app_channel,
  t.kyc_status, t.access_blocked, t.deleted_at::text AS deleted_at,
  t.amc_renewal_date::text AS amc_renewal_date, t.grace_until::text AS grace_until, t.online_catalogue_limit`;

export interface OnlineShop {
  id: string;
  name: string;
  slug: string;
  tier: TierKey;
  feature_overrides: Partial<Record<FeatureKey, boolean>> | null;
  status: string;
  app_channel: string;
  kyc_status: string;
  access_blocked: boolean | null;
  deleted_at: string | null;
  amc_renewal_date: string | null;
  grace_until: string | null;
  online_catalogue_limit: number;
}

export type OnlineAccess = { allowed: true; limit: number } | { allowed: false; reason: string; limit: number };

/** The same rules hide the public page and refuse a new publish. */
export function onlineCatalogueAccess(shop: OnlineShop, nowMs = Date.now()): OnlineAccess {
  const limit = Number(shop.online_catalogue_limit ?? 0);
  const no = (reason: string): OnlineAccess => ({ allowed: false, reason, limit });
  if (shop.app_channel !== "desktop") return no("This account uses the web app.");
  if (shop.deleted_at || shop.status !== "active" || shop.access_blocked) {
    return no("Your account is paused. Please contact the administrator.");
  }
  if (shop.kyc_status !== "approved") return no("Your account is waiting for approval.");
  if (shop.amc_renewal_date) {
    const lapsesAt = Date.parse(dueDateEndIso(shop.amc_renewal_date)) + DESKTOP_AUTO_GRACE_DAYS * 86_400_000;
    const extendedTo = shop.grace_until ? Date.parse(shop.grace_until) : 0;
    if (nowMs > Math.max(lapsesAt, extendedTo)) return no("Your renewal is overdue. Please renew your plan.");
  }
  if (!isFeatureEnabled(shop, "public_website_cms")) {
    return no("The online catalogue comes with Tier 4. Ask the administrator to upgrade or switch it on.");
  }
  if (limit <= 0) return no("The administrator has turned the online catalogue off for this account.");
  return { allowed: true, limit };
}

export interface SavedCatalogue {
  title: string;
  whatsapp: string;
  items: OnlineItem[];
  published_at: Date;
}

export async function readSavedCatalogue(client: PoolClient, tenantId: string): Promise<SavedCatalogue | null> {
  const res = await client.query<SavedCatalogue>(
    "SELECT title, whatsapp, items, published_at FROM public.online_catalogues WHERE tenant_id = $1",
    [tenantId]
  );
  return res.rows[0] ?? null;
}

/** What buyers may see now, or null. A lowered limit shortens the page at once. */
export async function loadPublicOnlineCatalogue(
  slug: string
): Promise<{ shop: OnlineShop; catalogue: SavedCatalogue } | null> {
  return withPlatformTx(async (client) => {
    const res = await client.query<OnlineShop>(
      `SELECT ${ONLINE_SHOP_COLUMNS} FROM public.tenants t WHERE t.slug = $1 LIMIT 1`,
      [slug]
    );
    const shop = res.rows[0];
    if (!shop) return null;
    const access = onlineCatalogueAccess(shop);
    if (!access.allowed) return null;
    const catalogue = await readSavedCatalogue(client, shop.id);
    if (!catalogue) return null;
    return { shop, catalogue: { ...catalogue, items: catalogue.items.slice(0, access.limit) } };
  });
}
