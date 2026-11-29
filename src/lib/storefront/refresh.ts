import { revalidatePath, revalidateTag } from "next/cache";

/** The tag on the saved copy of a shop's catalogue data. */
export const shopTag = (slug: string) => `shop:${slug}`;

/**
 * Buyers are shown saved copies of a shop's pages, so they barely touch the
 * database. Call this after a change they should see at once.
 */
export function refreshShopPages(slug: string) {
  revalidatePath(`/s/${slug}`);
  revalidatePath("/s/[slug]/product/[id]", "page");
  revalidateTag(shopTag(slug), { expire: 0 });
}
