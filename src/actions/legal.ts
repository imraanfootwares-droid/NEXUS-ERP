"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { getServerSessionContext } from "@/lib/auth/session";
import { withPlatformTx } from "@/lib/db";
import { findAcceptance, recordAcceptance } from "@/lib/legal/acceptance";

/** The business owner agrees to the current terms. */
export async function acceptTermsAction(): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await getServerSessionContext();
  if (!ctx?.tenant || ctx.impersonation || ctx.user.role !== "owner") {
    return { ok: false, error: "Only the business owner can accept the terms." };
  }
  const requestHeaders = await headers();
  const tenantId = ctx.tenant.id;
  try {
    await withPlatformTx(async (client) => {
      if (await findAcceptance(client, tenantId)) return;
      await recordAcceptance(client, {
        tenantId,
        userId: ctx.user.id,
        via: "first_use",
        ip: requestHeaders.get("cf-connecting-ip") ?? requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim(),
        userAgent: requestHeaders.get("user-agent"),
      });
    });
  } catch {
    return { ok: false, error: "Could not save. Please try again." };
  }
  revalidatePath("/dashboard", "layout");
  return { ok: true };
}
