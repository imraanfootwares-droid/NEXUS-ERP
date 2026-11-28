import crypto from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";
import { isConfigured, isDesktopMode } from "@/lib/env";

export function newDeviceToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashDeviceToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function cloudError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

/** Shared guard + body parsing for the routes the Windows app calls on the web app. */
export async function readCloudRequest<S extends z.ZodTypeAny>(
  request: NextRequest,
  schema: S
): Promise<{ data: z.infer<S> } | { response: NextResponse }> {
  // These routes exist only on the web app, never inside the Windows app itself.
  if (isDesktopMode()) return { response: cloudError("Not available.", 404) };
  if (!isConfigured.db) return { response: cloudError("The server database is not configured.", 503) };
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { response: cloudError("Invalid request.", 400) };
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      response: cloudError(
        issue ? `Please check "${issue.path.join(".")}": ${issue.message}` : "Invalid request.",
        400
      ),
    };
  }
  return { data: parsed.data };
}
