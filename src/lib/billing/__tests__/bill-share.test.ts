import { describe, expect, it } from "vitest";
import { verifySessionToken } from "@/lib/auth/crypto";
import { buildBillMessage, toWhatsAppNumber } from "@/lib/billing/bill-message";
import { signBillShareToken, verifyBillShareToken } from "@/lib/billing/share-link";

describe("sending a bill on WhatsApp", () => {
  it("accepts Indian and international numbers and rejects junk", () => {
    expect(toWhatsAppNumber("98765 43210")).toBe("919876543210");
    expect(toWhatsAppNumber("098765-43210")).toBe("919876543210");
    expect(toWhatsAppNumber("+971 50 123 4567")).toBe("971501234567");
    expect(toWhatsAppNumber("12345")).toBeNull();
    expect(toWhatsAppNumber(null)).toBeNull();
  });

  it("writes the amounts, balance and PDF link", () => {
    const text = buildBillMessage({
      kind: "invoice",
      shopName: "Test Shop",
      partyName: "Asha",
      billNumber: "INV-7",
      date: new Date("2026-11-28T06:00:00Z"),
      total: 1500,
      paid: 500,
      due: 1000,
      link: "https://example.test/bill",
    });
    expect(text).toContain("*Your bill INV-7*");
    expect(text).toContain("Balance: *₹1,000*");
    expect(text).toContain("https://example.test/bill");
  });

  it("omits the link and balance when there is nothing to show", () => {
    const text = buildBillMessage({
      kind: "purchase",
      shopName: "Test Shop",
      partyName: "Agra Leather",
      billNumber: "P-1",
      date: new Date(),
      total: 900,
      paid: 900,
      due: 0,
    });
    expect(text).toContain("*Purchase bill P-1*");
    expect(text).not.toContain("Balance");
    expect(text).not.toContain("PDF");
  });

  it("signs links that cannot be edited or used to sign in", async () => {
    const claims = { kind: "invoice" as const, billId: "b1", tenantId: "t1" };
    const token = await signBillShareToken(claims);
    expect(await verifyBillShareToken(token)).toEqual(claims);
    const [head, , sig] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({ k: "invoice", b: "b2", t: "t1", aud: "nexus-bill-share" })
    ).toString("base64url");
    expect(await verifyBillShareToken(`${head}.${forged}.${sig}`)).toBeNull();
    expect(await verifySessionToken(token)).toBeNull();
  });
});
