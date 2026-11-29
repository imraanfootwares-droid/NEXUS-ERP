import { z } from "zod";
import { CATALOGUE_PRICE_KINDS } from "@/lib/catalog/prices";

/**
 * The Windows app's online catalogue. The limits keep the website's cost small:
 * one saved row and at most one small photo per product for each business.
 */
export const ONLINE_CATALOGUE_DEFAULT_LIMIT = 50;
export const ONLINE_CATALOGUE_MAX_LIMIT = 500;
export const ONLINE_PHOTO_MAX_BYTES = 150 * 1024;
export const ONLINE_DESCRIPTION_MAX = 300;
/** A business can publish again only after this long. */
export const ONLINE_PUBLISH_GAP_SECONDS = 60;

const photo = z.object({
  hash: z.string().regex(/^[a-f0-9]{16,64}$/),
  type: z.enum(["image/jpeg", "image/webp", "image/png"]),
  bytes: z.number().int().positive().max(ONLINE_PHOTO_MAX_BYTES),
});

const item = z.object({
  name: z.string().trim().min(1).max(160),
  modelCode: z.string().trim().max(80),
  category: z.string().trim().max(80).nullable(),
  /** The price an enquiry quotes. */
  price: z.number().min(0).max(1_000_000_000).nullable(),
  /** The prices the shop chose to show. Apps before 1.8.0 send only `price`. */
  prices: z
    .array(z.object({ kind: z.enum(CATALOGUE_PRICE_KINDS), amount: z.number().min(0).max(1_000_000_000) }))
    .max(CATALOGUE_PRICE_KINDS.length)
    .optional(),
  description: z.string().max(ONLINE_DESCRIPTION_MAX).nullable().optional(),
  isNew: z.boolean(),
  photo: photo.nullable(),
});

const pc = {
  machineId: z.string().trim().min(16).max(128),
  machineCode: z.string().trim().min(4).max(64),
  appVersion: z.string().trim().max(32).optional(),
  deviceToken: z.string().min(32).max(128),
};

export const onlineCatalogueSchema = z.discriminatedUnion("action", [
  z.object({ ...pc, action: z.literal("status") }),
  z.object({ ...pc, action: z.literal("unpublish") }),
  /** Asks where to upload the photos the website does not have yet. */
  z.object({ ...pc, action: z.literal("prepare"), photos: z.array(photo).max(ONLINE_CATALOGUE_MAX_LIMIT) }),
  z.object({
    ...pc,
    action: z.literal("publish"),
    title: z.string().trim().min(1).max(120),
    whatsapp: z.string().regex(/^\d{8,20}$/, "Enter the WhatsApp number with digits only."),
    items: z.array(item).min(1).max(ONLINE_CATALOGUE_MAX_LIMIT),
  }),
]);

export type OnlinePhoto = z.infer<typeof photo>;
export type OnlineItemInput = z.infer<typeof item>;
export type OnlineCatalogueRequest = z.infer<typeof onlineCatalogueSchema>;

/** A product as saved on the website. */
export type OnlineItem = Omit<OnlineItemInput, "photo"> & { photoKey: string | null };

export interface OnlineCatalogueStatus {
  allowed: boolean;
  /** Why publishing is not possible. Null when it is. */
  reason: string | null;
  limit: number;
  url: string;
  published: { count: number; publishedAt: string } | null;
}

export interface OnlinePrepareResponse {
  uploads: Array<{ hash: string; uploadUrl: string }>;
}
