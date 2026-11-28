import crypto from "crypto";
import { SignJWT, jwtVerify } from "jose";
import type { ShareableBillKind } from "@/lib/billing/bill-message";
import { getAuthSecret } from "@/lib/env";

const AUDIENCE = "nexus-bill-share";
export const BILL_LINK_DAYS = 90;

/** A separate key, so a shared bill link can never be mistaken for a sign-in token. */
function shareKey(): Uint8Array {
  return crypto.createHmac("sha256", Buffer.from(getAuthSecret())).update(AUDIENCE).digest();
}

export interface BillShareClaims {
  kind: ShareableBillKind;
  billId: string;
  tenantId: string;
}

export async function signBillShareToken(claims: BillShareClaims): Promise<string> {
  return new SignJWT({ k: claims.kind, b: claims.billId, t: claims.tenantId })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${BILL_LINK_DAYS}d`)
    .sign(shareKey());
}

export async function verifyBillShareToken(token: string): Promise<BillShareClaims | null> {
  try {
    const { payload } = await jwtVerify(token, shareKey(), { audience: AUDIENCE, algorithms: ["HS256"] });
    const { k, b, t } = payload as { k?: unknown; b?: unknown; t?: unknown };
    if ((k !== "invoice" && k !== "purchase") || typeof b !== "string" || typeof t !== "string") return null;
    return { kind: k, billId: b, tenantId: t };
  } catch {
    return null;
  }
}
