"use client";

/**
 * Client-side photo compression to protect Cloudflare R2 10GB free tier.
 * Produces `full` (max 1200px, q=0.80, <= 500KB) and `thumb` (400px, q=0.75, ~20KB).
 */

/** Must match the value signed by the server for public uploads. */
export const IMAGE_CACHE_CONTROL = "public, max-age=31536000, immutable";

export interface CompressedImagePair {
  fullBlob: Blob;
  thumbBlob: Blob;
  hash: string;
}

async function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("This photo format is not supported. Please use a JPG, PNG or WebP image."));
    };
    img.src = url;
  });
}

/**
 * Photos are saved as JPEG on the web and in the Windows app: it is a format the
 * PDF exports can embed. WebP photos were silently left out of every PDF.
 */
async function renderJpeg(img: HTMLImageElement, maxDim: number, quality: number): Promise<Blob> {
  const ratio = Math.min(1, maxDim / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * ratio));
  const height = Math.max(1, Math.round(img.height * ratio));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");

  // JPEG has no transparency, so see-through areas become white.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  if (!jpeg) throw new Error("Could not process this photo. Please try another image.");
  return jpeg;
}

/** Shrinks a photo until it fits, so a large or detailed picture is never refused. */
async function renderWithin(img: HTMLImageElement, maxDim: number, quality: number, maxBytes: number): Promise<Blob> {
  let blob = await renderJpeg(img, maxDim, quality);
  while (blob.size > maxBytes && maxDim > 200) {
    maxDim = Math.round(maxDim * 0.85);
    quality = Math.max(0.5, quality - 0.07);
    blob = await renderJpeg(img, maxDim, quality);
  }
  return blob;
}

async function shortSha256Hex(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function compressBillImage(file: File): Promise<{ blob: Blob; hash: string }> {
  const img = await loadImage(file);
  const blob = await renderWithin(img, 1400, 0.78, 400 * 1024);
  const hash = await shortSha256Hex(blob);
  return { blob, hash };
}

export async function uploadPurchaseBillImage(
  file: File
): Promise<{ key: string; previewUrl: string; sizeKb: number }> {
  const { blob, hash } = await compressBillImage(file);
  const presign = await fetch("/api/storage/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      purpose: "purchase_bill",
      hash,
      contentLength: blob.size,
      contentType: blob.type,
    }),
  }).then((r) => r.json());

  if (presign.error) throw new Error(presign.error);
  if (presign.devFallback) {
    return {
      key: "",
      previewUrl: URL.createObjectURL(blob),
      sizeKb: Math.max(1, Math.round(blob.size / 1024)),
    };
  }
  const putRes = await fetch(presign.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": blob.type, "Cache-Control": IMAGE_CACHE_CONTROL },
    body: blob,
  });
  if (!putRes.ok) throw new Error("Failed to upload bill photo to storage.");
  return {
    key: presign.key,
    previewUrl: URL.createObjectURL(blob),
    sizeKb: Math.max(1, Math.round(blob.size / 1024)),
  };
}

export async function compressProductImage(file: File): Promise<CompressedImagePair> {
  const img = await loadImage(file);
  const fullBlob = await renderWithin(img, 1200, 0.8, 500 * 1024);
  const thumbBlob = await renderJpeg(img, 400, 0.75);
  const hash = await shortSha256Hex(fullBlob);
  return { fullBlob, thumbBlob, hash };
}

export async function compressLogoImage(file: File): Promise<{ blob: Blob; hash: string }> {
  const img = await loadImage(file);
  const blob = await renderWithin(img, 600, 0.85, 200 * 1024);
  const hash = await shortSha256Hex(blob);
  return { blob, hash };
}

export function deriveThumbKey(fullKey: string): string {
  if (fullKey.startsWith("data:") || fullKey.startsWith("http://") || fullKey.startsWith("https://")) {
    return fullKey;
  }
  if (fullKey.endsWith(".webp")) {
    return fullKey.replace(/\.webp$/, "_thumb.webp");
  }
  return `${fullKey}_thumb.webp`;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/**
 * Compresses the photo and uploads it directly to storage with presigned PUT URLs.
 * In Dev Preview Mode (when R2 env vars are not yet set), falls back to an in-memory data URL.
 */
export async function uploadProductPhotoToStorage(
  file: File
): Promise<{ fullKey: string; via: "r2" | "dev_preview" }> {
  const { fullBlob, thumbBlob, hash } = await compressProductImage(file);

  const pFullRes = await fetch("/api/storage/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      purpose: "product_full",
      hash,
      contentLength: fullBlob.size,
      contentType: fullBlob.type,
    }),
  });
  const pFull = await pFullRes.json();
  if (!pFullRes.ok || pFull.error) {
    throw new Error(pFull.error || "Failed to initialize photo upload.");
  }

  if (pFull.devFallback) {
    const dataUrl = await blobToDataUrl(thumbBlob);
    return { fullKey: dataUrl, via: "dev_preview" };
  }

  const pThumbRes = await fetch("/api/storage/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      purpose: "product_thumb",
      hash,
      contentLength: thumbBlob.size,
      contentType: thumbBlob.type,
    }),
  });
  const pThumb = await pThumbRes.json();
  if (!pThumbRes.ok || pThumb.error) {
    throw new Error(pThumb.error || "Failed to initialize thumbnail upload.");
  }

  const [upFull, upThumb] = await Promise.all([
    fetch(pFull.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": fullBlob.type, "Cache-Control": IMAGE_CACHE_CONTROL },
      body: fullBlob,
    }),
    fetch(pThumb.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": thumbBlob.type, "Cache-Control": IMAGE_CACHE_CONTROL },
      body: thumbBlob,
    }),
  ]);

  if (!upFull.ok || !upThumb.ok) {
    throw new Error("Photo upload failed. Please check your internet and try again.");
  }

  return { fullKey: pFull.key, via: "r2" };
}
