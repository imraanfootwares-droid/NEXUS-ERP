import { isDesktopMode } from "@/lib/env";
import { localReadBuffer } from "@/lib/storage/local-storage";
import { getPublicAssetUrl } from "@/lib/storage/s3-client";
import type { BrandConfig } from "@/types/database";

/** Detects true PNG or JPEG format from raw image magic bytes (ignores filename extension). */
function detectPdfImageMime(buf: Buffer): "image/png" | "image/jpeg" | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  return null;
}

/**
 * Resolves an image URL (data URI, local desktop asset, or remote URL) into a
 * base64 PNG/JPEG data URI that `@react-pdf/renderer` embeds cleanly with zero native DLLs.
 */
export async function fetchImageForPdf(
  url: string | null | undefined,
  _opts?: { format?: "jpeg" | "png"; maxDim?: number }
): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith("data:image/png;base64,") || url.startsWith("data:image/jpeg;base64,")) {
    return url;
  }
  if (url.startsWith("data:image/")) {
    return null;
  }

  // Desktop offline local asset fast-path: reads directly from local disk with zero HTTP fetch
  if (isDesktopMode() && url.startsWith("/api/local-storage/")) {
    const key = decodeURIComponent(url.slice("/api/local-storage/".length));
    const buf = localReadBuffer("public", key);
    if (!buf) return null;
    const mime = detectPdfImageMime(buf);
    if (!mime) return null;
    return `data:${mime};base64,${buf.toString("base64")}`;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      // No `cache` option: Cloudflare rejects some of its values and every photo
      // would then be missing from the website's PDFs.
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      const mime = detectPdfImageMime(buf);
      if (!mime) return null;
      return `data:${mime};base64,${buf.toString("base64")}`;
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    return null;
  }
}

/** The shop's uploaded logo, ready to print on any PDF; null when there is none. */
export async function shopLogoForPdf(brand: BrandConfig | null | undefined): Promise<string | null> {
  const source = brand?.logo_pdf_data_url || (brand?.logo_key ? getPublicAssetUrl(brand.logo_key) : null);
  return fetchImageForPdf(source, { format: "png", maxDim: 160 });
}
