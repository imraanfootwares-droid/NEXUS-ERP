import type { PoolClient } from "pg";
import type { StorefrontConfig } from "@/types/database";

/**
 * Which prices a catalogue shows. The shop picks any of them, or none for a
 * catalogue of photos and descriptions only. Prices that were not picked must
 * never leave the server.
 */
export const CATALOGUE_PRICE_KINDS = ["mrp", "retail", "wholesale", "cost"] as const;
export type CataloguePriceKind = (typeof CATALOGUE_PRICE_KINDS)[number];

export const CATALOGUE_PRICE_LABEL: Record<CataloguePriceKind, string> = {
  mrp: "MRP",
  retail: "Retail",
  wholesale: "Wholesale",
  cost: "Cost",
};

export interface CataloguePrice {
  kind: CataloguePriceKind;
  amount: number;
}

export type ProductPrices = Record<CataloguePriceKind, number | null>;

/** Known kinds only, once each, always in the same order. */
export function cleanPriceKinds(raw: unknown): CataloguePriceKind[] {
  const asked = Array.isArray(raw) ? raw : [];
  return CATALOGUE_PRICE_KINDS.filter((kind) => asked.includes(kind));
}

/**
 * Reads "mrp,retail" or "none" from an address. "hide" and a single name are how
 * older links wrote it. Null means the address does not say.
 */
export function parsePriceParam(value: string | null | undefined): CataloguePriceKind[] | null {
  if (value === null || value === undefined || value === "") return null;
  return cleanPriceKinds(value.split(","));
}

export const priceParam = (kinds: CataloguePriceKind[]) => (kinds.length ? kinds.join(",") : "none");

/** The saved choice for the PDF and the shared link. Older shops saved one price or "hide". */
export function cataloguePriceKinds(config: Partial<StorefrontConfig> | null | undefined): CataloguePriceKind[] {
  if (Array.isArray(config?.catalogue_prices)) return cleanPriceKinds(config.catalogue_prices);
  const old = config?.catalogue_price_display;
  return old === "hide" ? [] : old === "wholesale" ? ["wholesale"] : ["retail"];
}

/**
 * The saved choice for the Windows app's online catalogue. Until the shop picks
 * one it follows the PDF, but cost is never put online without being picked there.
 */
export function onlinePriceKinds(config: Partial<StorefrontConfig> | null | undefined): CataloguePriceKind[] {
  if (Array.isArray(config?.online_prices)) return cleanPriceKinds(config.online_prices);
  return cataloguePriceKinds(config).filter((kind) => kind !== "cost");
}

/** The picked prices a product actually has. A price of zero means "not set". */
export function pickPrices(prices: ProductPrices | undefined, kinds: CataloguePriceKind[]): CataloguePrice[] {
  return kinds.flatMap((kind) => {
    const amount = Number(prices?.[kind] ?? 0);
    return amount > 0 ? [{ kind, amount }] : [];
  });
}

/** The price a buyer's enquiry quotes: the selling price shown. Never the cost. */
export function enquiryPrice(prices: CataloguePrice[]): CataloguePrice | null {
  for (const kind of ["retail", "wholesale", "mrp"] as const) {
    const found = prices.find((p) => p.kind === kind);
    if (found) return found;
  }
  return null;
}

export const formatRupees = (amount: number) =>
  amount.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 });

/** Each product's lowest price of every kind across its sizes and colours. Server only. */
export async function loadProductPrices(client: PoolClient, tenantId: string): Promise<Map<string, ProductPrices>> {
  const res = await client.query<{ product_id: string } & ProductPrices>(
    `SELECT product_id,
            MIN(NULLIF(mrp, 0))::float8 AS mrp,
            MIN(NULLIF(selling_price, 0))::float8 AS retail,
            MIN(NULLIF(wholesale_price, 0))::float8 AS wholesale,
            MIN(NULLIF(cost_price, 0))::float8 AS cost
     FROM public.product_variants
     WHERE tenant_id = $1 AND is_active = true
     GROUP BY product_id`,
    [tenantId]
  );
  return new Map(res.rows.map(({ product_id, ...prices }) => [product_id, prices]));
}
