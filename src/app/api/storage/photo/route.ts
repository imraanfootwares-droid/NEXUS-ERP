import { NextResponse, type NextRequest } from "next/server";
import { canAccess } from "@/lib/auth/access";
import { getServerSessionContext } from "@/lib/auth/session";
import { readObject } from "@/lib/storage/s3-client";

export const runtime = "nodejs";

/**
 * Hands one of the signed-in shop's own product photos back to its browser, so an
 * older WebP photo can be re-saved in a format the PDF exports can print.
 */
export async function GET(request: NextRequest) {
  const ctx = await getServerSessionContext();
  if (!ctx || !ctx.tenant) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!canAccess(ctx, "website.manage").allowed && !canAccess(ctx, "stock.manage").allowed && !canAccess(ctx, "catalogue.export").allowed) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const key = request.nextUrl.searchParams.get("key") || "";
  if (!key.startsWith(`public/${ctx.tenant.id}/products/`) || key.includes("..")) {
    return NextResponse.json({ error: "Invalid photo." }, { status: 400 });
  }
  const bytes = await readObject("public", key);
  if (!bytes) return NextResponse.json({ error: "Photo not found." }, { status: 404 });
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  return new NextResponse(new Uint8Array(bytes), {
    headers: { "Content-Type": jpeg ? "image/jpeg" : "image/webp", "Cache-Control": "private, no-store" },
  });
}
