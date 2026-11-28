import { NextResponse, type NextRequest } from "next/server";
import { isDesktopMode } from "@/lib/env";
import { localUploadBuffer, verifyLocalUploadToken } from "@/lib/storage/local-storage";

export const runtime = "nodejs";

/** Accepts local presigned PUT uploads in Windows desktop mode (replaces S3/R2 PUT). */
export async function PUT(request: NextRequest) {
  if (!isDesktopMode()) {
    return NextResponse.json({ error: "Not available outside desktop mode." }, { status: 404 });
  }
  const token = request.nextUrl.searchParams.get("token");
  if (!token) {
    return NextResponse.json({ error: "Missing upload token." }, { status: 400 });
  }
  const payload = verifyLocalUploadToken(token);
  if (!payload) {
    return NextResponse.json({ error: "Invalid or expired upload token." }, { status: 403 });
  }

  // Only the size this PC signed for is accepted; there is no other limit.
  const maxAllowed = payload.contentLength + 64;
  const declaredLen = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLen) && declaredLen > maxAllowed) {
    return NextResponse.json({ error: "Upload exceeds signed content length." }, { status: 413 });
  }

  // Stream with strict byte cap so an oversized payload can never exhaust memory
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxAllowed) {
        await reader.cancel().catch(() => undefined);
        return NextResponse.json({ error: "Upload exceeds signed content length." }, { status: 413 });
      }
      chunks.push(value);
    }
  }
  const raw = Buffer.concat(chunks);

  localUploadBuffer(payload.kind, payload.key, raw);
  return new NextResponse(null, { status: 200 });
}
