import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { TIER_DEFAULT_FEATURES } from "@/lib/constants/saas";
import { ACCEPTED_SLUGS, legalDocuments } from "../documents";
import { isLegalReady } from "../operator";

const filled = {
  fullName: "Test Operator",
  address: "1 Test Street, Chennai 600001",
  email: "legal@example.test",
  phone: "+91 90000 00000",
  city: "Chennai",
  state: "Tamil Nadu",
};

describe("legal documents", () => {
  it("stay unpublished until every operator detail is filled", () => {
    expect(isLegalReady(filled)).toBe(true);
    for (const key of Object.keys(filled) as Array<keyof typeof filled>) {
      expect(isLegalReady({ ...filled, [key]: "" })).toBe(false);
    }
  });

  it("leave no blanks once filled", () => {
    const text = JSON.stringify(legalDocuments(filled));
    expect(text).not.toMatch(/\[(Your|City|State)/);
    expect(text).toContain("Test Operator");
  });

  it("include every document a customer is asked to accept, each with a unique address", () => {
    const slugs = legalDocuments(filled).map((d) => d.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of ACCEPTED_SLUGS) expect(slugs).toContain(slug);
  });
});

describe("PDF catalogue plan", () => {
  it("is included from Tier 3, with the website still Tier 4", () => {
    expect(TIER_DEFAULT_FEATURES.tier_3).toContain("pdf_catalogue_export");
    expect(TIER_DEFAULT_FEATURES.tier_2).not.toContain("pdf_catalogue_export");
    expect(TIER_DEFAULT_FEATURES.tier_3).not.toContain("public_website_cms");
    const sql = fs.readFileSync(path.join(process.cwd(), "db/migrations/0026_pdf_catalogue_tier3.sql"), "utf8");
    expect(sql).toContain("'tier_3'");
    expect(sql).toContain("pdf_catalogue_export");
  });
});
