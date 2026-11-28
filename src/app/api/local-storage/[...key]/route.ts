import { NextResponse, type NextRequest } from "next/server";
import { isDesktopMode } from "@/lib/env";
import { guessContentType, localReadBuffer } from "@/lib/storage/local-storage";

export const runtime = "nodejs";

/** Serves local public assets (product images, logos, bill photos) in Windows desktop mode. */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ key: string[] }> }
) {
  if (!isDesktopMode()) {
    return NextResponse.json({ error: "Not available outside desktop mode." }, { status: 404 });
  }
  const { key } = await context.params;
  if (!key || key.length === 0) {
    return NextResponse.json({ error: "Missing asset key." }, { status: 400 });
  }
  const joined = key.join("/");
  try {
    let resolvedKey = joined;
    let buf = localReadBuffer("public", resolvedKey);
    // Fallback: if a derived `_thumb.webp` thumbnail wasn't stored separately, serve the full image
    if (!buf && resolvedKey.endsWith("_thumb.webp")) {
      resolvedKey = resolvedKey.replace(/_thumb\.webp$/, ".webp");
      buf = localReadBuffer("public", resolvedKey);
    }
    if (!buf) {
      return NextResponse.json({ error: "Asset not found." }, { status: 404 });
    }
    // Inspect true image magic bytes so JPEG/PNG stored under .webp keys always get the exact Content-Type
    let contentType = guessContentType(resolvedKey);
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      contentType = "image/jpeg";
    } else if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      contentType = "image/png";
    }
    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    return NextResponse.json({ error: "Invalid asset key." }, { status: 400 });
  }
}
