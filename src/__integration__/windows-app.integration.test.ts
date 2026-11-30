/**
 * Every business feature, run exactly as the Windows app runs it: Windows mode,
 * a real embedded database, a real signed licence and a real signed-in session.
 *
 *   npm run test:windows
 *
 * Skipped during `npm test`, because it needs the throwaway database the runner starts.
 */
import crypto from "crypto";
import { NextRequest } from "next/server";
import { Pool } from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    has: (name: string) => jar.has(name),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => jar.set(name, value),
    delete: (name: string) => jar.delete(name),
  }),
  headers: async () => new Headers({ host: "127.0.0.1:3000" }),
}));
vi.mock("next/cache", () => ({ revalidatePath() {}, revalidateTag() {}, unstable_cache: <T>(fn: T) => fn }));
vi.mock("next/navigation", () => ({
  redirect(url: string) {
    throw new Error(`REDIRECT ${url}`);
  },
  notFound() {
    throw new Error("NOTFOUND");
  },
}));

const enabled = Boolean(process.env.NEXUS_WINDOWS_TEST);
const db = new Pool({ connectionString: process.env.DATABASE_URL });
afterAll(async () => {
  await db.end();
  await globalThis.__nexusPgPool?.end();
});

const BASE = "http://127.0.0.1:3000";
const DAY = 86_400_000;
const state: Record<string, any> = {};

const one = async <T = any>(sql: string, params: unknown[] = []): Promise<T> => (await db.query(sql, params)).rows[0] as T;
const all = async <T = any>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.query(sql, params)).rows as T[];
const num = async (sql: string, params: unknown[] = []) => Number(Object.values((await one(sql, params)) ?? { n: 0 })[0] ?? 0);
const stock = (variantId: string, branchId: string = state.branch) =>
  num("SELECT COALESCE(SUM(quantity),0) FROM branch_stock WHERE variant_id = $1 AND branch_id = $2", [variantId, branchId]);
const customerDue = (id: string) => num("SELECT current_due FROM customers WHERE id = $1", [id]);
const supplierDue = (id: string) => num("SELECT current_due FROM suppliers WHERE id = $1", [id]);

function request(path: string, init: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { host: "127.0.0.1:3000", origin: BASE, "content-type": "application/json" };
  if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  return new NextRequest(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}
const params = <T>(value: T) => ({ params: Promise.resolve(value) });

/** Runs a route and keeps any cookie it sets, like a browser. */
async function call(handler: (r: NextRequest, c?: any) => Promise<Response>, req: NextRequest, context?: unknown) {
  const res = await handler(req, context);
  const setCookies = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  for (const line of setCookies) {
    const [pair] = line.split(";");
    const at = pair.indexOf("=");
    const name = pair.slice(0, at);
    const value = pair.slice(at + 1);
    if (!value || /max-age=0|expires=thu, 01 jan 1970/i.test(line)) jar.delete(name);
    else jar.set(name, value);
  }
  return res;
}

const keys = () => ({ privateKey: process.env.NEXUS_TEST_PRIVATE_KEY! });
function sign(prefix: "NX1" | "NXPW1", payload: object): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = crypto.sign(null, Buffer.from(`${prefix}.${encoded}`, "utf8"), keys().privateKey).toString("base64url");
  return `${prefix}.${encoded}.${signature}`;
}
async function applyLicence(change: Record<string, unknown> = {}) {
  const { applySignedLicenseToken, getDesktopLicenseStatus } = await import("@/lib/licensing/store");
  const { syncLicenseTierToLocalDb } = await import("@/lib/licensing/sync-tier");
  const machineId = getDesktopLicenseStatus()!.machineCode;
  const result = applySignedLicenseToken(
    sign("NX1", {
      v: 1,
      licenseId: "LIC-TEST",
      shopName: "Test Footwear",
      machineId,
      status: "active",
      tier: "tier_4",
      featureOverrides: {},
      maxUsers: 15,
      maxBranches: 10,
      maxStorageMb: 1024,
      dueDate: new Date(Date.now() + 200 * DAY).toISOString(),
      amountDue: 0,
      currency: "INR",
      reminderDays: 3,
      autoGraceDays: 2,
      customGraceUntil: null,
      message: null,
      contact: null,
      issuedAt: new Date().toISOString(),
      leaseExpiresAt: null,
      nonce: crypto.randomUUID(),
      ...change,
    })
  );
  if (!result.ok) throw new Error(result.error);
  await syncLicenseTierToLocalDb(result.evaluation);
  return result.evaluation;
}

/** Builds a bill the way the billing screen does. */
async function bill(
  lines: Array<{ v: any; qty: number; price?: number }>,
  extra: Record<string, unknown> = {},
  options: { paid?: number; discountPct?: number; mode?: string; placeOfSupply?: string } = {}
) {
  const { calculateInvoiceGst } = await import("@/lib/gst/calculator");
  const type = (extra.invoice_type as any) ?? "sale";
  const calc = calculateInvoiceGst({
    invoice_type: type,
    tax_mode: type === "estimate_bill_of_supply" ? "none" : "inclusive",
    branch_state_code: "27",
    place_of_supply_state_code: options.placeOfSupply ?? "27",
    bill_discount_type: options.discountPct ? "percent" : null,
    bill_discount_value: options.discountPct ?? 0,
    items: lines.map((l) => ({
      variant_id: l.v.id,
      product_name: l.v.name,
      sku: l.v.sku,
      hsn_code: "6403",
      qty: l.qty,
      unit_price: l.price ?? Number(l.v.selling_price),
      fallback_gst_rate: 5,
    })),
  });
  const paid = options.paid ?? calc.grand_total;
  return {
    idempotency_key: crypto.randomUUID(),
    draft_id: null,
    is_draft: false,
    branch_id: state.branch,
    invoice_type: type,
    customer_id: null,
    customer_snapshot: { name: "Walk-In Customer", state_code: options.placeOfSupply ?? "27" },
    tax_mode: type === "estimate_bill_of_supply" ? "none" : "inclusive",
    supply_type: calc.supply_type,
    subtotal: calc.subtotal,
    discount_type: options.discountPct ? "percent" : null,
    discount_value: options.discountPct ?? 0,
    discount_amount: calc.discount_amount,
    taxable_amount: calc.taxable_amount,
    cgst_amount: calc.cgst_amount,
    sgst_amount: calc.sgst_amount,
    igst_amount: calc.igst_amount,
    round_off: calc.round_off,
    grand_total: calc.grand_total,
    paid_amount: paid,
    credit_redeemed: 0,
    items: calc.items,
    payments: paid > 0 ? [{ mode: options.mode ?? "cash", amount: paid }] : [],
    ...extra,
  };
}

describe.skipIf(!enabled).sequential("Windows app — every feature", () => {
  describe("activation, sign-in and sign-out", () => {
    it("starts locked on a new PC and unlocks with an activation key", async () => {
      const { getDesktopLicenseStatus } = await import("@/lib/licensing/store");
      expect(getDesktopLicenseStatus()).toMatchObject({ locked: true, reason: "no_license" });
      expect(await applyLicence()).toMatchObject({ locked: false, tier: "tier_4" });
    });

    it("creates the shop and signs the owner in", async () => {
      const { POST } = await import("@/app/api/auth/signup/route");
      const { LEGAL_VERSION } = await import("@/lib/legal/operator");
      const res = await call(
        POST,
        request("/api/auth/signup", {
          method: "POST",
          body: {
            businessName: "Test Footwear",
            verticalKey: "footwear",
            fullName: "Test Owner",
            email: "owner@test.shop",
            password: "OwnerPass#1",
            phone: "9000000001",
            address: "Test Street",
            acceptedTerms: LEGAL_VERSION,
          },
        })
      );
      expect(await res.json()).toMatchObject({ ok: true });
      const t = await one("SELECT id, tier, kyc_status FROM tenants");
      expect(t).toMatchObject({ tier: "tier_4", kyc_status: "approved" });
      state.tenant = t.id;
      state.branch = (await one("SELECT id FROM branches WHERE tenant_id = $1", [t.id])).id;
      await db.query("UPDATE branches SET state_code = '27', gstin = '27ABCDE1234F1Z5' WHERE id = $1", [state.branch]);
      state.owner = (await one("SELECT id FROM profiles WHERE role = 'owner'")).id;
      const { getServerSessionContext } = await import("@/lib/auth/session");
      expect((await getServerSessionContext())?.user.role).toBe("owner");
    });

    it("signs out, refuses a wrong password and signs in again", async () => {
      const auth = await import("@/app/api/auth/route");
      await call(auth.DELETE, request("/api/auth?scope=tenant", { method: "DELETE" }));
      const { getServerSessionContext } = await import("@/lib/auth/session");
      expect(await getServerSessionContext()).toBeNull();
      const bad = await call(auth.POST, request("/api/auth", { method: "POST", body: { identifier: "owner@test.shop", password: "wrong-pass" } }));
      expect(bad.status).toBe(401);
      const good = await call(auth.POST, request("/api/auth", { method: "POST", body: { identifier: "owner@test.shop", password: "OwnerPass#1" } }));
      expect(good.status).toBe(200);
      state.ownerCookies = new Map(jar);
    });

    it("changes the password and keeps the session", async () => {
      const auth = await import("@/app/api/auth/route");
      const res = await call(auth.PATCH, request("/api/auth", { method: "PATCH", body: { action: "change_password", currentPassword: "OwnerPass#1", newPassword: "OwnerPass#2" } }));
      expect(res.status).toBe(200);
      const { getServerSessionContext } = await import("@/lib/auth/session");
      expect(await getServerSessionContext()).not.toBeNull();
      const { changeMyPasswordAction, updateMyProfileAction } = await import("@/actions/settings");
      await changeMyPasswordAction({ currentPassword: "OwnerPass#2", newPassword: "OwnerPass#3" });
      await updateMyProfileAction({ fullName: "Test Owner Renamed", email: "owner@test.shop", phone: "9000000002" });
      expect((await one("SELECT full_name FROM profiles WHERE id = $1", [state.owner])).full_name).toBe("Test Owner Renamed");
      state.ownerCookies = new Map(jar);
      expect(await getServerSessionContext()).not.toBeNull();
    });

    it("resets a forgotten password with an offline code from the administrator", async () => {
      const auth = await import("@/app/api/auth/route");
      const { getDesktopLicenseStatus } = await import("@/lib/licensing/store");
      const code = sign("NXPW1", {
        v: 1,
        type: "password_override",
        machineId: getDesktopLicenseStatus()!.machineCode,
        targetIdentifier: "owner@test.shop",
        expiresAt: new Date(Date.now() + DAY).toISOString(),
        issuedAt: new Date().toISOString(),
        nonce: crypto.randomUUID(),
      });
      const body = { action: "desktop_override_password", overrideCode: code, identifier: "owner@test.shop", newPassword: "OwnerPass#4" };
      const res = await call(auth.PATCH, request("/api/auth", { method: "PATCH", body }));
      expect(await res.json()).toMatchObject({ ok: true });
      const again = await call(auth.PATCH, request("/api/auth", { method: "PATCH", body }));
      expect(again.status, "an offline reset code works only once").toBe(400);
      jar.clear();
      const login = await call(auth.POST, request("/api/auth", { method: "POST", body: { identifier: "owner@test.shop", password: "OwnerPass#4" } }));
      expect(login.status).toBe(200);
      state.ownerCookies = new Map(jar);
    });
  });

  describe("shop settings, branches and staff", () => {
    it("saves the business profile, tax rules and ledger settings", async () => {
      const s = await import("@/actions/settings");
      await s.updateBusinessBillingProfileAction({ legal_name: "Test Footwear", gstin: "27ABCDE1234F1Z5", address: "1 Test Road" } as any);
      await s.updateTaxConfigAction({ default_tax_mode: "inclusive", allow_negative_stock: false } as any);
      await s.upsertVariantAxisAction({ name: "Width", presetValues: ["Narrow", "Wide"] });
      await s.createCustomFieldAction({ fieldKey: "season", label: "Season", fieldType: "text", options: [], showOnBill: false, showOnWebsite: false, showInCatalogue: true });
      const field = await one("SELECT id FROM custom_field_definitions WHERE field_key = 'season'");
      await s.updateCustomFieldAction({ id: field.id, label: "Season 2026", fieldType: "text", options: [], showOnBill: true, showOnWebsite: false, showInCatalogue: true });
      await s.deleteCustomFieldAction(field.id);
      const axis = await one("SELECT id FROM variant_axis_definitions WHERE name = 'Width'");
      await s.deleteVariantAxisAction(axis.id);
      expect(await num("SELECT COUNT(*) FROM variant_axis_definitions WHERE name = 'Width'")).toBe(0);
    });

    it("adds, edits and removes branches", async () => {
      const s = await import("@/actions/settings");
      await s.createBranchAction({ name: "Second Shop", code: "SEC", type: "retail", stateCode: "27" });
      await s.createBranchAction({ name: "Temp Store", code: "TMP", type: "warehouse", stateCode: "33" });
      state.branch2 = (await one("SELECT id FROM branches WHERE code = 'SEC'")).id;
      const temp = (await one("SELECT id FROM branches WHERE code = 'TMP'")).id;
      await s.updateBranchAction({ id: state.branch2, name: "Second Shop Edited", code: "SEC", type: "retail", stateCode: "27" });
      await s.deleteBranchAction(temp);
      expect(await num("SELECT COUNT(*) FROM branches WHERE id = $1", [temp])).toBe(0);
    });

    it("creates staff who can sign in with only their own permissions", async () => {
      const s = await import("@/actions/settings");
      const auth = await import("@/app/api/auth/route");
      await s.createStaffAction({ fullName: "Counter Staff", username: "counter1", role: "worker", password: "Worker#Pass1", branchIds: [state.branch] });
      const staff = await one("SELECT id FROM profiles WHERE username = 'counter1'");
      state.staff = staff.id;
      await s.updateStaffAction({ id: staff.id, fullName: "Counter Staff One", role: "worker" });
      await s.resetStaffPasswordAction(staff.id, "Worker#Pass2");

      jar.clear();
      let res = await call(auth.POST, request("/api/auth", { method: "POST", body: { identifier: "counter1", password: "Worker#Pass2" } }));
      expect(res.status).toBe(200);
      const billing = await import("@/actions/billing");
      const inventory = await import("@/actions/inventory");
      await expect(billing.cancelInvoiceAction(crypto.randomUUID(), "no")).rejects.toThrow();
      await expect(inventory.createSupplierAction({ name: "Not Allowed" })).rejects.toThrow();
      await expect(s.createStaffAction({ fullName: "X Y", username: "x1", role: "worker", password: "Password#12", branchIds: [] })).rejects.toThrow();
      await call(auth.DELETE, request("/api/auth?scope=tenant", { method: "DELETE" }));

      jar.clear();
      state.ownerCookies.forEach((v: string, k: string) => jar.set(k, v));
      await s.toggleStaffActiveAction(staff.id, false);
      jar.clear();
      res = await call(auth.POST, request("/api/auth", { method: "POST", body: { identifier: "counter1", password: "Worker#Pass2" } }));
      expect(res.status, "a disabled person cannot sign in").toBe(403);
      state.ownerCookies.forEach((v: string, k: string) => jar.set(k, v));
      await s.toggleStaffActiveAction(staff.id, true);
      await s.updateTenantRolePermissionAction("worker", "billing.cancel", false);
    });
  });

  describe("suppliers, products and stock", () => {
    it("adds, edits and deletes suppliers", async () => {
      const inv = await import("@/actions/inventory");
      await inv.createSupplierAction({ name: "Agra Leather", phone: "9000000010", suppliedProducts: ["Leather", "Leather"] });
      await inv.createSupplierAction({ name: "Unused Supplier" });
      state.supplier = (await one("SELECT id FROM suppliers WHERE name = 'Agra Leather'")).id;
      await inv.updateSupplierAction({ id: state.supplier, name: "Agra Leather Works", phone: "9000000011" });
      const unused = (await one("SELECT id FROM suppliers WHERE name = 'Unused Supplier'")).id;
      expect(await inv.deleteSupplierAction(unused)).toEqual({ ok: true });
    });

    it("creates a product with sizes and opening stock", async () => {
      const inv = await import("@/actions/inventory");
      const input = {
        modelCode: "sandal-1",
        name: "Leather Sandal",
        category: "Sandals",
        uom: "PAIR",
        hsnCode: "6403",
        gstRate: 5,
        customFields: {},
        costPrice: 200,
        mrp: 600,
        sellingPrice: 500,
        wholesalePrice: 400,
        lowStockThreshold: 3,
        combinations: [{ size: "7" }, { size: "8" }],
        supplierId: state.supplier,
        openingStock: { branchId: state.branch, quantity: 20 },
      };
      const made = await inv.createProductWithVariantsAction(input);
      expect(made).toMatchObject({ ok: true });
      expect(await inv.createProductWithVariantsAction(input)).toMatchObject({ ok: false, error: expect.stringContaining("already exists") });
      state.product = (made as any).productId;
      const variants = await all(
        "SELECT v.id, v.sku, v.selling_price, p.name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.id = $1 ORDER BY v.sku",
        [state.product]
      );
      expect(variants).toHaveLength(2);
      [state.v7, state.v8] = variants;
      expect(await stock(state.v7.id)).toBe(20);
    });

    it("edits, adjusts, deletes and restores products", async () => {
      const inv = await import("@/actions/inventory");
      expect(
        await inv.updateProductAction({ productId: state.product, modelCode: "SANDAL-1", name: "Leather Sandal Pro", uom: "PAIR", gstRate: 5, sellingPrice: 500 })
      ).toEqual({ ok: true });
      state.v7.name = state.v8.name = "Leather Sandal Pro";
      await inv.adjustStockAction({ branchId: state.branch, variantId: state.v8.id, changeQty: 5, reason: "adjustment" });
      expect(await stock(state.v8.id)).toBe(25);
      await inv.adjustStockAction({ branchId: state.branch, variantId: state.v8.id, changeQty: -5, reason: "stock_count" });
      expect(await stock(state.v8.id)).toBe(20);
      await expect(inv.adjustStockAction({ branchId: state.branch, variantId: state.v8.id, changeQty: -999, reason: "adjustment" })).rejects.toThrow();
      await inv.deleteProductAction(state.product);
      expect(await num("SELECT COUNT(*) FROM products WHERE id = $1 AND is_active", [state.product])).toBe(0);
      await inv.restoreProductAction(state.product);
      expect(await num("SELECT COUNT(*) FROM product_variants WHERE product_id = $1 AND is_active", [state.product])).toBe(2);
    });

    it("imports stock in bulk", async () => {
      const inv = await import("@/actions/inventory");
      const job = await inv.createImportJobAction(state.branch, 1);
      await inv.stageImportChunkAction(job, [
        {
          rowNo: 1,
          payload: { model_code: "BULK-1", name: "Bulk Shoe", sku: "BULK-1-8", size: "8", opening_qty: 12, cost_price: 100, selling_price: 300, mrp: 350, wholesale_price: 250, gst_rate: 5, hsn_code: "6403", uom: "PAIR", attributes: { size: "8" } },
        },
      ]);
      const result = await inv.commitImportJobAction(job);
      expect(result).toEqual({ ok: true, committed_rows: 1 });
      const row = await one("SELECT v.id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.model_code = 'BULK-1'");
      expect(await stock(row.id)).toBe(12);
    });

    it("imports a large file, and names the barcode that is used twice", async () => {
      const inv = await import("@/actions/inventory");
      const { parseStockRows } = await import("@/lib/import/stock-parser");
      const sheet = Array.from({ length: 3000 }, (_, i) => ({
        model_code: `LOAD-${i}`, name: `जूता ${i}`, sku: `LOAD-${i}`, barcode: `00${i}`, opening_qty: "2", selling_price: "300", gst_rate: "",
      }));
      const upload = async (rows: Array<Record<string, unknown>>) => {
        const parsed = parseStockRows(rows, ["size"], [], "Pair");
        expect(parsed.errors).toEqual([]);
        const job = await inv.createImportJobAction(state.branch, parsed.validRows.length);
        for (let i = 0; i < parsed.validRows.length; i += 500) {
          await inv.stageImportChunkAction(job, parsed.validRows.slice(i, i + 500).map((r) => ({ rowNo: r.rowNo, payload: r as any })));
        }
        return inv.commitImportJobAction(job);
      };
      const products = () => num("SELECT COUNT(*) FROM products WHERE model_code LIKE 'LOAD-%'");
      const clash = await upload([...sheet.slice(0, 10), { ...sheet[10], barcode: "003" }]);
      expect(clash).toMatchObject({ ok: false, error: "Barcode 003 is used by two different items. Nothing was imported." });
      expect(await products()).toBe(0);
      expect(await upload(sheet)).toEqual({ ok: true, committed_rows: 3000 });
      expect(await products()).toBe(3000);
      expect(await one("SELECT name, gst_rate::float AS gst FROM products WHERE model_code = 'LOAD-7'")).toEqual({ name: "जूता 7", gst: 5 });
    }, 60_000);
  });

  describe("customers and billing", () => {
    it("adds, edits and removes customers", async () => {
      const inv = await import("@/actions/inventory");
      const base = { customerType: "wholesale" as const, defaultDiscountPct: 0, creditLimit: 100000, creditDays: 30, stateCode: "27" };
      await inv.createCustomerAction({ name: "Asha Traders", phone: "9000000099", ...base });
      await inv.createCustomerAction({ name: "Old Customer", ...base });
      state.customer = (await one("SELECT id FROM customers WHERE name = 'Asha Traders'")).id;
      await inv.updateCustomerAction({ id: state.customer, name: "Asha Traders Pvt", phone: "9000000099", ...base });
      await inv.deleteCustomerAction((await one("SELECT id FROM customers WHERE name = 'Old Customer'")).id);
      expect(await num("SELECT COUNT(*) FROM customers WHERE is_active")).toBe(1);
    });

    it("creates a cash bill, takes stock out and never double-saves", async () => {
      const billing = await import("@/actions/billing");
      const payload = await bill([{ v: state.v7, qty: 3 }]);
      expect(payload.grand_total).toBe(1500);
      const id = await billing.createOrFinalizeInvoiceAction(payload);
      expect(await billing.createOrFinalizeInvoiceAction(payload)).toBe(id);
      expect(await stock(state.v7.id)).toBe(17);
      const row = await one("SELECT invoice_number, status, taxable_amount, cgst_amount, sgst_amount FROM invoices WHERE id = $1", [id]);
      expect(row.status).toBe("paid");
      expect(row.invoice_number).toBeTruthy();
      expect(Number(row.taxable_amount) + Number(row.cgst_amount) + Number(row.sgst_amount)).toBeCloseTo(1500, 1);
      state.cashBill = id;
      state.cashPayload = payload;
      const preview = await billing.getInvoicePreviewAction(id);
      expect(preview.ok).toBe(true);
    });

    it("creates credit, split-payment, discounted, inter-state, estimate and draft bills", async () => {
      const billing = await import("@/actions/billing");
      const credit = await billing.createOrFinalizeInvoiceAction(
        await bill([{ v: state.v7, qty: 2 }], { customer_id: state.customer, customer_snapshot: { name: "Asha Traders Pvt", gstin: "27AAAAA0000A1Z5", state_code: "27" } }, { paid: 400 })
      );
      state.creditBill = credit;
      expect(await one("SELECT status, due_amount::float AS due FROM invoices WHERE id = $1", [credit])).toEqual({ status: "partial", due: 600 });
      expect(await customerDue(state.customer)).toBe(600);

      const split = await bill([{ v: state.v8, qty: 1 }]);
      split.payments = [{ mode: "cash", amount: 200 }, { mode: "upi", amount: 300 }];
      state.splitBill = await billing.createOrFinalizeInvoiceAction(split);
      expect(await num("SELECT COUNT(*) FROM invoice_payments WHERE invoice_id = $1", [state.splitBill])).toBe(2);

      const discounted = await bill([{ v: state.v8, qty: 2 }], {}, { discountPct: 10 });
      expect(discounted.grand_total).toBe(900);
      await billing.createOrFinalizeInvoiceAction(discounted);

      const inter = await bill([{ v: state.v8, qty: 1 }], { customer_snapshot: { name: "TN Buyer", gstin: "33AAAAA0000A1Z5", state_code: "33" } }, { placeOfSupply: "33" });
      expect(inter.supply_type).toBe("inter_state");
      const interId = await billing.createOrFinalizeInvoiceAction(inter);
      expect(Number((await one("SELECT igst_amount FROM invoices WHERE id = $1", [interId])).igst_amount)).toBeGreaterThan(0);

      const before = await stock(state.v8.id);
      await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v8, qty: 1 }], { invoice_type: "estimate_bill_of_supply" }));
      expect(await stock(state.v8.id), "stock follows every finalised bill").toBe(before - 1);

      const draft = await bill([{ v: state.v8, qty: 1 }], { is_draft: true }, { paid: 0 });
      const draftId = await billing.createOrFinalizeInvoiceAction(draft);
      expect(await stock(state.v8.id)).toBe(before - 1);
      const finalised = await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v8, qty: 1 }], { draft_id: draftId }));
      expect(finalised).toBe(draftId);
      expect(await stock(state.v8.id)).toBe(before - 2);

      const throwaway = await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v8, qty: 1 }], { is_draft: true }, { paid: 0 }));
      await billing.deleteDraftInvoiceAction(throwaway);
      expect(await num("SELECT COUNT(*) FROM invoices WHERE id = $1", [throwaway])).toBe(0);
    });

    it("refuses to sell more than the stock on hand", async () => {
      const billing = await import("@/actions/billing");
      const count = await num("SELECT COUNT(*) FROM invoices");
      await expect(billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v7, qty: 999 }]))).rejects.toThrow();
      expect(await num("SELECT COUNT(*) FROM invoices")).toBe(count);
    });

    it("collects a customer's due", async () => {
      const billing = await import("@/actions/billing");
      await billing.collectCustomerDueAction({ customerId: state.customer, invoiceId: state.creditBill, amount: 100, mode: "upi" });
      expect(await customerDue(state.customer)).toBe(500);
      expect((await one("SELECT due_amount::float AS due FROM invoices WHERE id = $1", [state.creditBill])).due).toBe(500);
      const found = await billing.searchCustomersForBillingAction("Asha", "due");
      expect(found.total).toBe(1);
    });

    it("edits a bill, keeps history and reverts it", async () => {
      const r = await import("@/actions/bill-revisions");
      const before = await stock(state.v7.id);
      await r.updateFinalizedInvoiceAction(state.cashBill, await bill([{ v: state.v7, qty: 5 }]));
      expect(await stock(state.v7.id)).toBe(before - 2);
      expect((await one("SELECT grand_total::float AS g, status FROM invoices WHERE id = $1", [state.cashBill]))).toEqual({ g: 2500, status: "paid" });
      const history = await r.getRevisionHistoryAction("invoice", state.cashBill);
      const list: any[] = Array.isArray(history) ? history : (history as any).revisions;
      expect(list.length).toBeGreaterThan(0);
      await r.revertInvoiceToVersionAction(state.cashBill, list[0].id);
      expect((await one("SELECT grand_total::float AS g FROM invoices WHERE id = $1", [state.cashBill])).g).toBe(1500);
      expect(await stock(state.v7.id)).toBe(before);
    });

    it("keeps the customer's due right when a credit bill is edited", async () => {
      const r = await import("@/actions/bill-revisions");
      // The credit bill was Rs 1000 with Rs 400 paid at the counter and Rs 100 collected later.
      const row = await one("SELECT paid_amount::float AS paid FROM invoices WHERE id = $1", [state.creditBill]);
      expect(row.paid).toBe(500);
      await r.updateFinalizedInvoiceAction(
        state.creditBill,
        await bill([{ v: state.v7, qty: 3 }], { customer_id: state.customer, customer_snapshot: { name: "Asha Traders Pvt", state_code: "27" } }, { paid: 500 })
      );
      expect(await customerDue(state.customer)).toBe(1000);
    });

    it("deletes a bill, restores stock and dues, and brings it back from Trash", async () => {
      const r = await import("@/actions/bill-revisions");
      const trash = await import("@/actions/trash");
      const stockBefore = await stock(state.v7.id);
      const dueBefore = await customerDue(state.customer);
      await r.deleteInvoiceAction(state.creditBill, "test delete");
      expect(await num("SELECT COUNT(*) FROM invoices WHERE id = $1", [state.creditBill])).toBe(0);
      expect(await stock(state.v7.id)).toBe(stockBefore + 3);
      expect(await customerDue(state.customer)).toBe(dueBefore - 1000);
      const item = await one("SELECT id FROM trash_items WHERE entity_id::text = $1", [state.creditBill]);
      await trash.restoreTrashItemAction(item.id);
      expect(await num("SELECT COUNT(*) FROM invoices WHERE id = $1", [state.creditBill])).toBe(1);
      expect(await stock(state.v7.id)).toBe(stockBefore);
      expect(await customerDue(state.customer)).toBe(dueBefore);
    });

    it("cancels a bill and puts the goods back", async () => {
      const billing = await import("@/actions/billing");
      const before = await stock(state.v7.id);
      const id = await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v7, qty: 1 }]));
      await billing.cancelInvoiceAction(id, "wrong bill");
      expect((await one("SELECT status FROM invoices WHERE id = $1", [id])).status).toBe("cancelled");
      expect(await stock(state.v7.id)).toBe(before);
      await expect(billing.cancelInvoiceAction(id, "again")).rejects.toThrow();
      expect(await stock(state.v7.id)).toBe(before);
    });

    it("takes a return and an exchange", async () => {
      const billing = await import("@/actions/billing");
      const sold = await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v7, qty: 4 }]));
      const info = await billing.getInvoiceItemsForReturnAction(sold);
      const line = info.items[0];
      const before7 = await stock(state.v7.id);
      const before8 = await stock(state.v8.id);
      // The same fields the return screen sends.
      const returnPayload = (qty: number) => ({
        idempotency_key: crypto.randomUUID(),
        parent_invoice_id: sold,
        subtotal: Math.round((500 * qty * 10000) / 105) / 100,
        taxable_amount: Math.round((500 * qty * 10000) / 105) / 100,
        cgst_amount: Math.round((500 * qty - (500 * qty) / 1.05) * 50) / 100,
        sgst_amount: Math.round((500 * qty - (500 * qty) / 1.05) * 50) / 100,
        igst_amount: 0,
        round_off: 0,
        grand_total: 500 * qty,
        refund_paid: 500 * qty,
        credit_to_balance: 0,
        return_items: [
          {
            variant_id: line.variant_id,
            product_name: line.product_name,
            sku: line.sku,
            hsn_code: line.hsn_code,
            qty,
            unit_price: 500,
            taxable_value: Math.round((500 * qty * 10000) / 105) / 100,
            gst_rate: 5,
            cgst: Math.round((500 * qty - (500 * qty) / 1.05) * 50) / 100,
            sgst: Math.round((500 * qty - (500 * qty) / 1.05) * 50) / 100,
            igst: 0,
            line_total: 500 * qty,
          },
        ],
      });
      await billing.processReturnOrExchangeAction(returnPayload(1));
      expect(await stock(state.v7.id)).toBe(before7 + 1);
      const exchange = await billing.processReturnOrExchangeAction({ ...returnPayload(1), refund_paid: 0, exchange_replacement: { variant_id: state.v8.id, qty: 1, payment_mode: "cash" } });
      expect(exchange.exchangeInvoiceId).toBeTruthy();
      expect(await stock(state.v7.id)).toBe(before7 + 2);
      expect(await stock(state.v8.id)).toBe(before8 - 1);
      await expect(billing.processReturnOrExchangeAction(returnPayload(10)), "cannot return more than was sold").rejects.toThrow();
      const r = await import("@/actions/bill-revisions");
      await expect(r.deleteInvoiceAction(sold)).rejects.toThrow();
      state.returnedBill = sold;
    });

    it("records, edits, deletes and restores expenses, and closes the day", async () => {
      const billing = await import("@/actions/billing");
      const trash = await import("@/actions/trash");
      const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
      await billing.recordExpenseAction({ branchId: state.branch, category: "Tea", amount: 50, mode: "cash", expenseDate: today });
      const expense = await one("SELECT id FROM expenses");
      await billing.updateExpenseAction({ id: expense.id, category: "Tea & Snacks", amount: 70, mode: "cash" });
      await billing.deleteExpenseAction(expense.id);
      expect(await num("SELECT COUNT(*) FROM expenses")).toBe(0);
      const item = await one("SELECT id FROM trash_items WHERE entity_type = 'expense'");
      await trash.restoreTrashItemAction(item.id);
      expect(Number((await one("SELECT amount FROM expenses")).amount)).toBe(70);
      await billing.closeDayCashAction({ branchId: state.branch, closeDate: today, countedCash: 1000 });
      expect(await num("SELECT COUNT(*) FROM day_closes")).toBe(1);
    });

    it("saves bill designs and the billing screen layout", async () => {
      const billing = await import("@/actions/billing");
      await billing.saveBillTemplateAction({ name: "Thermal", format: "thermal_80mm", isDefault: false, config: { bill_category: "gst" } as any });
      const template = await one("SELECT id FROM bill_templates WHERE name = 'Thermal'");
      await billing.saveBillTemplateAction({ id: template.id, name: "Thermal 80", format: "thermal_80mm", isDefault: true, config: { bill_category: "gst" } as any });
      await billing.savePosScreenLayoutAction({ layout: "list", show_thumbs: false, show_hsn_col: true, quick_pay_modes: ["cash", "upi"] });
      await billing.saveBillTemplateAction({ id: template.id, name: "Thermal 80", format: "thermal_80mm", isDefault: false, config: { bill_category: "gst" } as any });
      await billing.deleteBillTemplateAction(template.id);
      expect(await num("SELECT COUNT(*) FROM bill_templates WHERE id = $1", [template.id])).toBe(0);
    });

    it("syncs a bill made while the counter was offline", async () => {
      const sync = await import("@/app/api/sync/route");
      const register = await call(sync.POST, request("/api/sync", { method: "POST", body: { action: "register_device", branch_id: state.branch, label: "Counter" } }));
      expect(register.status).toBe(200);
      const device = await register.json();
      const pull = await call(sync.GET, request(`/api/sync?branch_id=${state.branch}`));
      expect(pull.status).toBe(200);
      const payload = await bill([{ v: state.v8, qty: 1 }]);
      const before = await stock(state.v8.id);
      const body = {
        entries: [
          {
            idempotency_key: payload.idempotency_key,
            op: "create_invoice",
            user_id: state.owner,
            branch_id: state.branch,
            device_id: device.device_id,
            device_seq: device.next_seq,
            payload: { ...payload, offline: { device_id: device.device_id, device_seq: device.next_seq, offline_created_at: new Date().toISOString() } },
          },
        ],
      };
      const res = await call(sync.POST, request("/api/sync", { method: "POST", body }));
      const json = await res.json();
      expect(res.status, JSON.stringify(json)).toBe(200);
      expect(await stock(state.v8.id), JSON.stringify(json)).toBe(before - 1);
    });
  });

  describe("purchases, supplier payments and ledgers", () => {
    const purchase = (qty: number, paid: number) => ({
      branchId: state.branch,
      supplierId: state.supplier,
      billNumber: "AL-001",
      purchaseType: "finished_goods" as const,
      paidAmount: paid,
      itcCgst: 0,
      itcSgst: 0,
      itcIgst: 0,
      items: [{ variant_id: state.v7.id, item_description: "Sandal 7", qty, unit_cost: 200, gst_rate: 5, line_total: 200 * qty }],
    });

    it("adds a purchase bill that raises stock and the amount owed", async () => {
      const inv = await import("@/actions/inventory");
      const before = await stock(state.v7.id);
      const res = await inv.recordPurchaseAction(purchase(10, 500));
      expect(res).toMatchObject({ ok: true, total: 2000 });
      state.po = (res as any).purchaseId;
      expect(await stock(state.v7.id)).toBe(before + 10);
      expect(await supplierDue(state.supplier)).toBe(1500);
      await inv.recordSupplierPaymentAction({ supplierId: state.supplier, amount: 300, mode: "bank_transfer" });
      expect(await supplierDue(state.supplier)).toBe(1200);
      expect((await inv.getSupplierHistoryAction(state.supplier)).length).toBe(1);
    });

    it("edits, reverts, deletes and restores a purchase bill", async () => {
      const r = await import("@/actions/bill-revisions");
      const trash = await import("@/actions/trash");
      const before = await stock(state.v7.id);
      const dueBefore = await supplierDue(state.supplier);
      const current = (await r.getPurchaseForEditAction(state.po))!;
      await r.updatePurchaseOrderAction(state.po, {
        billNumber: current.bill_number,
        paidAmount: current.paid_amount,
        notes: current.notes,
        items: [{ ...current.items[0], qty: 12 }],
      });
      expect(await stock(state.v7.id)).toBe(before + 2);
      expect(await supplierDue(state.supplier)).toBe(dueBefore + 400);
      const history: any = await r.getRevisionHistoryAction("purchase", state.po);
      const list: any[] = Array.isArray(history) ? history : history.revisions;
      await r.revertPurchaseOrderToVersionAction(state.po, list[0].id);
      expect(await stock(state.v7.id)).toBe(before);
      expect(await supplierDue(state.supplier)).toBe(dueBefore);
      await r.deletePurchaseOrderAction(state.po, "test");
      expect(await stock(state.v7.id)).toBe(before - 10);
      const item = await one("SELECT id FROM trash_items WHERE entity_type = 'purchase'");
      await trash.restoreTrashItemAction(item.id);
      expect(await stock(state.v7.id)).toBe(before);
      expect(await supplierDue(state.supplier), "deleting and restoring leaves the amount owed unchanged").toBe(dueBefore);
    });

    it("adds money and manual entries in a ledger", async () => {
      const ledger = await import("@/actions/party-ledger");
      const due = await customerDue(state.customer);
      await ledger.recordPartyMoneyTransactionAction({ partyType: "customer", partyId: state.customer, direction: "add", amount: 250, mode: "cash" });
      expect(await customerDue(state.customer)).toBe(due + 250);
      await ledger.recordPartyMoneyTransactionAction({ partyType: "customer", partyId: state.customer, direction: "deduct", amount: 250, mode: "cash" });
      expect(await customerDue(state.customer)).toBe(due);
      await ledger.savePartyLedgerEntryAction({ partyType: "customer", partyId: state.customer, sourceType: "manual", entryDate: new Date().toISOString().slice(0, 10), voucherNo: "M-1", particulars: "Opening balance", debit: 100, credit: 0, extraFields: {}, items: [] });
      const entry = await one("SELECT id FROM party_ledger_entries WHERE voucher_no = 'M-1'");
      await ledger.deleteManualPartyLedgerEntryAction("customer", state.customer, entry.id);
      expect(await customerDue(state.customer)).toBe(due);
    });
  });

  describe("transfers, production, storefront and enquiries", () => {
    it("sends stock to another branch and receives it", async () => {
      const inv = await import("@/actions/inventory");
      const from = await stock(state.v7.id);
      const id = await inv.createAndDispatchTransferAction({ fromBranchId: state.branch, toBranchId: state.branch2, items: [{ variant_id: state.v7.id, qty_sent: 5, transfer_price: 200, gst_rate: 5 }] });
      state.transfer = id;
      expect(await stock(state.v7.id)).toBe(from - 5);
      expect((await inv.getTransferItemsAction(id)).length).toBe(1);
      await inv.receiveTransferAction(id, [{ variant_id: state.v7.id, qty_received: 4, discrepancy_note: "one short" }]);
      expect(await stock(state.v7.id, state.branch2)).toBe(4);
    });

    it("records factory production through its stages", async () => {
      const inv = await import("@/actions/inventory");
      const before = await stock(state.v8.id);
      await inv.recordProductionBatchAction({ branchId: state.branch, stage: "cutting", items: [{ variant_id: state.v8.id, qty: 6, unit_cost: 180 }] });
      const batch = await one("SELECT id FROM production_batches ORDER BY created_at DESC LIMIT 1");
      for (const stage of ["stitching", "finishing", "packed"] as const) {
        try {
          await inv.advanceProductionBatchStageAction(batch.id, stage as any);
        } catch (err) {
          state.stageError = `${stage}: ${(err as Error).message}`;
        }
      }
      const end = await one("SELECT stage FROM production_batches WHERE id = $1", [batch.id]);
      expect(await stock(state.v8.id), `stage=${end.stage} ${state.stageError ?? ""}`).toBe(before + 6);
    });

    it("saves website, catalogue and enquiry settings", async () => {
      const sf = await import("@/actions/storefront");
      const enq = await import("@/actions/enquiries");
      await sf.updateStorefrontConfigAction({ price_display: "retail", whatsapp_number: "919000000001", hero_title: "New Arrivals" } as any);
      await sf.updateCatalogueSettingsAction({ catalogue_prices: ["wholesale"], whatsapp_number: "919000000001", show_sizes: true, show_brand: true, show_description: true, show_carton_info: true });
      const cfg = (await one("SELECT storefront_config FROM tenants WHERE id = $1", [state.tenant])).storefront_config;
      expect(cfg.hero_title).toBe("New Arrivals");
      expect(cfg.catalogue_prices).toEqual(["wholesale"]);
      await sf.toggleProductWebFlagsAction(state.product, { is_published_web: true, is_new_arrival: true });
      await sf.createQuickCatalogueItemAction({ modelCode: "QUICK-1", name: "Quick Item", retailPrice: 99, wholesalePrice: 80 });
      await enq.updateEnquirySettingsAction({ enquiryChannel: "both", whatsappNumber: "919000000001" });
    });
  });

  describe("money stays consistent", () => {
    const ledgerBalance = async (type: "customer" | "supplier", id: string) => {
      const { loadPartyLedger } = await import("@/lib/ledger/party-ledger");
      const { withTenantTx } = await import("@/lib/db");
      const statement = await withTenantTx({ tenantId: state.tenant, isPlatformAdmin: false }, (c) => loadPartyLedger(c, state.tenant, type, id));
      const rows = statement!.rows;
      return rows.reduce((sum, r) => sum + r.debit - r.credit, 0);
    };
    const fresh = async (name: string) => {
      const inv = await import("@/actions/inventory");
      await inv.createCustomerAction({ name, customerType: "retail", defaultDiscountPct: 0, creditLimit: 100000, creditDays: 30, stateCode: "27" });
      return (await one("SELECT id FROM customers WHERE name = $1", [name])).id as string;
    };
    const creditSale = async (customer: string, qty: number, paid: number) => {
      const billing = await import("@/actions/billing");
      await (await import("@/actions/inventory")).adjustStockAction({ branchId: state.branch, variantId: state.v7.id, changeQty: qty, reason: "adjustment" });
      return billing.createOrFinalizeInvoiceAction(
        await bill([{ v: state.v7, qty }], { customer_id: customer, customer_snapshot: { name: "Ledger", state_code: "27" } }, { paid })
      );
    };
    const returnOne = async (invoice: string, settle: "refund" | "credit") => {
      const billing = await import("@/actions/billing");
      const line = (await billing.getInvoiceItemsForReturnAction(invoice)).items[0];
      await billing.processReturnOrExchangeAction({
        idempotency_key: crypto.randomUUID(),
        parent_invoice_id: invoice,
        subtotal: 476.19, taxable_amount: 476.19, cgst_amount: 11.9, sgst_amount: 11.91, igst_amount: 0, round_off: 0,
        grand_total: 500,
        refund_paid: settle === "refund" ? 500 : 0,
        credit_to_balance: settle === "credit" ? 500 : 0,
        return_items: [{ variant_id: line.variant_id, product_name: line.product_name, sku: line.sku, hsn_code: line.hsn_code, qty: 1, unit_price: 500, taxable_value: 476.19, gst_rate: 5, cgst: 11.9, sgst: 11.91, igst: 0, line_total: 500 }],
      });
    };

    it("statement matches the amount owed after a credit sale and a payment against it", async () => {
      const billing = await import("@/actions/billing");
      const c = await fresh("Ledger One");
      const id = await creditSale(c, 2, 0);
      await billing.collectCustomerDueAction({ customerId: c, invoiceId: id, amount: 400, mode: "cash" });
      expect(await customerDue(c)).toBe(600);
      expect(await ledgerBalance("customer", c)).toBeCloseTo(600, 1);
      await expect(billing.collectCustomerDueAction({ customerId: c, invoiceId: id, amount: -50, mode: "cash" })).rejects.toThrow();
    });

    it("a cash sale that is returned and refunded leaves nothing owed either way", async () => {
      const c = await fresh("Ledger Refund");
      const id = await creditSale(c, 1, 500);
      await returnOne(id, "refund");
      expect(await customerDue(c)).toBe(0);
      expect(await ledgerBalance("customer", c)).toBeCloseTo(0, 1);
    });

    it("a cash sale returned as store credit shows as credit", async () => {
      const c = await fresh("Ledger Credit");
      const id = await creditSale(c, 1, 500);
      await returnOne(id, "credit");
      expect(await num("SELECT credit_balance FROM customers WHERE id = $1", [c])).toBe(500);
      expect(await ledgerBalance("customer", c)).toBeCloseTo(-500, 1);
    });

    it("returning goods that were never paid for reduces what the customer owes", async () => {
      const c = await fresh("Ledger Unpaid Return");
      const id = await creditSale(c, 2, 0);
      await returnOne(id, "credit");
      expect(await customerDue(c)).toBe(500);
      expect(await num("SELECT credit_balance FROM customers WHERE id = $1", [c]), "no spendable credit for unpaid goods").toBe(0);
      expect(await ledgerBalance("customer", c)).toBeCloseTo(500, 1);
    });

    it("cancelling a credit bill removes the amount owed", async () => {
      const billing = await import("@/actions/billing");
      const c = await fresh("Ledger Cancel");
      const id = await creditSale(c, 1, 0);
      await billing.cancelInvoiceAction(id, "mistake");
      expect(await customerDue(c)).toBe(0);
      expect(await ledgerBalance("customer", c)).toBeCloseTo(0, 1);
    });

    it("the supplier statement matches the amount owed", async () => {
      expect(await ledgerBalance("supplier", state.supplier)).toBeCloseTo(await supplierDue(state.supplier), 1);
    });
  });

  describe("reports, exports and PDFs", () => {
    const range = "from=2000-01-01&to=2099-12-31";

    it("exports every report as Excel, CSV and (where offered) JSON, with the right rows", async () => {
      const route = await import("@/app/api/exports/[type]/route");
      const valuation = await import("@/app/api/exports/stock-valuation/route");
      const XLSX = await import("xlsx");
      // The Stock Valuation PDF and Excel are the Stock Value export, which has the product photos.
      const open = async (type: string, format: string) => {
        const res = await call(route.GET as any, request(`/api/exports/${type}?${range}&format=${format}`), params({ type }));
        if (res.status !== 307) return res;
        const to = new URL(res.headers.get("location")!, BASE);
        expect(to.pathname, `${type} ${format}`).toBe("/api/exports/stock-valuation");
        return call(valuation.GET as any, request(`${to.pathname}${to.search}`));
      };
      const salesBills = await num("SELECT COUNT(*) FROM invoices WHERE status <> 'draft'");
      for (const type of ["sales_register", "gstr1", "purchase_register", "hsn_summary", "stock_valuation"]) {
        for (const format of ["xlsx", "csv"]) {
          const res = await open(type, format);
          expect(res.status, `${type} ${format}`).toBe(200);
          const buf = Buffer.from(await res.arrayBuffer());
          const book = XLSX.read(format === "csv" ? buf.toString("utf8") : buf, { type: format === "csv" ? "string" : "buffer" });
          const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
          expect(rows.length, `${type} ${format} has rows`).toBeGreaterThan(0);
          if (type === "sales_register") expect(rows.length).toBe(salesBills);
          state[`${type}_${format}`] = rows;
        }
      }
      for (const type of ["sales_register", "gstr1", "purchase_register", "hsn_summary", "stock_valuation"]) {
        const res = await open(type, "pdf");
        expect(res.status, `${type} pdf`).toBe(200);
        expect(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString(), type).toBe("%PDF");
      }
      for (const type of ["eway_json", "irp_json"]) {
        const res = await call(route.GET as any, request(`/api/exports/${type}?${range}`), params({ type }));
        expect(res.status, type).toBe(200);
        expect((await res.json()).type).toBe(type);
      }
    });

    it("keeps the GST summary equal to the bills", async () => {
      const taxable = await num("SELECT SUM(taxable_value) FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id WHERE i.status NOT IN ('draft','cancelled') AND i.invoice_type <> 'return_credit_note'");
      const returned = await num("SELECT COALESCE(SUM(taxable_value),0) FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id WHERE i.status NOT IN ('draft','cancelled') AND i.invoice_type = 'return_credit_note'");
      const summary = (state.hsn_summary_xlsx as any[]).reduce((s, r) => s + Number(r.taxable_value), 0);
      // Credit notes must reduce, not add to, the outward supplies in the summary.
      expect(summary).toBeCloseTo(taxable - Math.abs(returned), 1);
    });

    it("downloads the whole shop's data in every format", async () => {
      const route = await import("@/app/api/exports/all/route");
      for (const format of ["xlsx", "csv", "pdf"]) {
        const res = await call(route.GET as any, request(`/api/exports/all?format=${format}`));
        const buf = Buffer.from(await res.arrayBuffer());
        expect(res.status, format).toBe(200);
        expect(buf.length, format).toBeGreaterThan(500);
        if (format === "pdf") expect(buf.subarray(0, 4).toString()).toBe("%PDF");
        else expect(buf.subarray(0, 2).toString()).toBe("PK");
      }
    });

    it("exports customer and supplier ledgers and the stock valuation", async () => {
      const ledger = await import("@/app/api/exports/party-ledger/[type]/[id]/route");
      for (const [type, id] of [["customer", state.customer], ["supplier", state.supplier]]) {
        for (const format of ["pdf", "xlsx", "csv"]) {
          const res = await call(ledger.GET as any, request(`/api/exports/party-ledger/${type}/${id}?format=${format}`), params({ type, id }));
          expect(res.status, `${type} ledger ${format}`).toBe(200);
          expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(50);
        }
      }
      const valuation = await import("@/app/api/exports/stock-valuation/route");
      for (const format of ["pdf", "xlsx", "csv"]) {
        const res = await call(valuation.GET as any, request(`/api/exports/stock-valuation?format=${format}`));
        expect(res.status, `valuation ${format}`).toBe(200);
      }
    });

    it("makes bill, purchase, delivery challan and catalogue PDFs", async () => {
      const docs = await import("@/app/api/documents/[type]/[id]/route");
      const catalogue = await import("@/app/api/public/catalogue/[slug]/route");
      const targets: Array<[string, string]> = [
        ["invoice", state.cashBill],
        ["invoice", state.creditBill],
        ["invoice", state.returnedBill],
        ["purchase", state.po],
        ["challan", state.transfer],
        ["catalogue", state.tenant],
      ];
      for (const [type, id] of targets) {
        const res = await call(docs.GET as any, request(`/api/documents/${type}/${id}`), params({ type, id }));
        const buf = Buffer.from(await res.arrayBuffer());
        expect(res.status, `${type} ${buf.subarray(0, 200).toString()}`).toBe(200);
        expect(buf.subarray(0, 4).toString(), type).toBe("%PDF");
      }
      const slug = (await one("SELECT slug FROM tenants WHERE id = $1", [state.tenant])).slug;
      const res = await call(catalogue.GET as any, request(`/api/public/catalogue/${slug}?download=1`), params({ slug }));
      expect(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString()).toBe("%PDF");
    });
  });

  describe("plans, blocking and backups", () => {
    it("limits features to the plan and returns them after an upgrade", async () => {
      await applyLicence({ tier: "tier_1", maxUsers: 5, maxBranches: 1 });
      const { getServerSessionContext } = await import("@/lib/auth/session");
      const ctx = (await getServerSessionContext())!;
      expect(ctx.enabledFeatures.pdf_catalogue_export).toBe(false);
      expect(ctx.enabledFeatures.gst_billing_pdf).toBe(true);
      const billing = await import("@/actions/billing");
      await expect(billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v7, qty: 1 }])), "Tier 1 can still bill").resolves.toBeTruthy();
      const inv = await import("@/actions/inventory");
      await expect(inv.createAndDispatchTransferAction({ fromBranchId: state.branch, toBranchId: state.branch2, items: [] })).rejects.toThrow();
      await applyLicence({ tier: "tier_3" });
      expect((await getServerSessionContext())!.enabledFeatures.pdf_catalogue_export).toBe(true);
      await applyLicence();
    });

    it("locks when blocked or unpaid, keeps the data and opens again", async () => {
      const bills = await num("SELECT COUNT(*) FROM invoices");
      let status = await applyLicence({ status: "blocked", message: "Payment pending" });
      expect(status).toMatchObject({ locked: true, reason: "manual_block" });
      status = await applyLicence();
      expect(status.locked).toBe(false);
      status = await applyLicence({ dueDate: new Date(Date.now() - 10 * DAY).toISOString(), amountDue: 1000 });
      expect(status.locked).toBe(true);
      status = await applyLicence({ dueDate: new Date(Date.now() - 10 * DAY).toISOString(), customGraceUntil: new Date(Date.now() + 5 * DAY).toISOString() });
      expect(status.locked).toBe(false);
      await applyLicence();
      expect(await num("SELECT COUNT(*) FROM invoices")).toBe(bills);
    });

    it("saves a backup on this PC", async () => {
      const { POST } = await import("@/app/api/desktop/backup/route");
      const res = await call(POST as any, request("/api/desktop/backup", { method: "POST", body: { action: "backup_local" } }));
      const json = await res.json();
      expect(res.status, JSON.stringify(json)).toBe(200);
      expect(json.ok, JSON.stringify(json)).toBe(true);
    });
  });

  describe("uploaded photos appear in the exports", () => {
    const photo = async () => {
      const sharp = (await import("sharp")).default;
      return sharp({ create: { width: 60, height: 40, channels: 3, background: { r: 200, g: 30, b: 30 } } }).jpeg().toBuffer();
    };
    /** Uploads the way the screens do: ask for an upload address, then send the file. */
    const upload = async (purpose: string, hash: string, bytes: Buffer) => {
      const { POST } = await import("@/app/api/storage/presign/route");
      const res = await call(POST as any, request("/api/storage/presign", { method: "POST", body: { purpose, hash, contentLength: bytes.length, contentType: "image/jpeg" } }));
      const json = await res.json();
      expect(res.status, JSON.stringify(json)).toBe(200);
      const { PUT } = await import("@/app/api/local-storage/upload/route");
      const put = await PUT(new NextRequest(`${BASE}${json.uploadUrl}`, { method: "PUT", body: new Uint8Array(bytes), headers: { "content-type": "image/jpeg" } }));
      expect(put.status).toBe(200);
      return json.key as string;
    };
    const pictures = async (res: Response) => {
      expect(res.status).toBe(200);
      const pdf = Buffer.from(await res.arrayBuffer());
      expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
      return (pdf.toString("latin1").match(/\/Subtype\s*\/Image/g) ?? []).length;
    };

    it("prints product photos in the catalogue and stock value PDFs", async () => {
      const bytes = await photo();
      const full = await upload("product_full", "photo0001", bytes);
      await upload("product_thumb", "photo0001", bytes);
      const catalogue = await import("@/app/api/public/catalogue/[slug]/route");
      const slug = (await one("SELECT slug FROM tenants WHERE id = $1", [state.tenant])).slug;
      const get = () => call(catalogue.GET as any, request(`/api/public/catalogue/${slug}?download=1`), params({ slug }));
      const before = await pictures(await get());
      const sf = await import("@/actions/storefront");
      await sf.confirmProductImageAction(state.product, full);
      expect(await pictures(await get()), "catalogue").toBeGreaterThan(before);

      const valuation = await import("@/app/api/exports/stock-valuation/route");
      expect(await pictures(await call(valuation.GET as any, request("/api/exports/stock-valuation?format=pdf"))), "stock value").toBeGreaterThan(0);
      expect(await sf.listPhotosToPrepareAction(), "nothing to convert in the Windows app").toEqual([]);

      // Excel files hold the photos too: the Stock Value sheet and the Products sheet of the full download.
      const { unzipSync } = await import("fflate");
      const excelPictures = async (res: Response) => {
        expect(res.status).toBe(200);
        const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
        return Object.keys(files).filter((f) => f.startsWith("xl/media/")).length;
      };
      expect(
        await excelPictures(await call(valuation.GET as any, request("/api/exports/stock-valuation?format=xlsx"))),
        "stock value Excel"
      ).toBeGreaterThan(0);
      const everything = await import("@/app/api/exports/all/route");
      expect(await excelPictures(await call(everything.GET as any, request("/api/exports/all?format=xlsx"))), "full data Excel").toBeGreaterThan(0);
    });

    it("keeps a picture that another product still shows", async () => {
      const bytes = await photo();
      const key = await upload("product_full", "shared001", bytes);
      await upload("product_thumb", "shared001", bytes);
      const sf = await import("@/actions/storefront");
      const [first, second] = await all<{ id: string }>("SELECT id FROM products WHERE tenant_id = $1 ORDER BY model_code LIMIT 2", [state.tenant]);
      await sf.confirmProductImageAction(first.id, key);
      await sf.confirmProductImageAction(second.id, key);
      const { localHeadObject } = await import("@/lib/storage/local-storage");
      const kept = () => localHeadObject("public", key.replace(/^public\//, "")).exists || localHeadObject("public", key).exists;
      expect(kept()).toBe(true);
      await sf.removeProductImageAction(first.id, key);
      expect(kept(), "still used by the second product").toBe(true);
      await sf.removeProductImageAction(second.id, key);
      expect(kept()).toBe(false);
    });

    it("prints the supplier's bill photo in the purchase bill PDF", async () => {
      const key = await upload("purchase_bill", "bill00001", await photo());
      const inv = await import("@/actions/inventory");
      const made = await inv.recordPurchaseAction({
        supplierId: state.supplier, branchId: state.branch, billNumber: "PHOTO-1", purchaseType: "finished_goods",
        itcCgst: 0, itcSgst: 0, itcIgst: 0, paidAmount: 0, notes: "Checked", billImageKey: key,
        items: [{ variant_id: state.v7.id, item_description: "Sandal", qty: 1, unit_cost: 200, gst_rate: 5, line_total: 200 }],
      } as any);
      expect(made, JSON.stringify(made)).toMatchObject({ ok: true });
      const documents = await import("@/app/api/documents/[type]/[id]/route");
      const id = (made as any).purchaseId;
      expect(await pictures(await call(documents.GET as any, request(`/api/documents/purchase/${id}`), params({ type: "purchase", id })))).toBeGreaterThan(0);
    });
  });

  describe("billing integrity", () => {
    /** A product with its own stock, so these checks do not depend on earlier ones. */
    const product = async (code: string, quantity: number) => {
      const inv = await import("@/actions/inventory");
      const made = await inv.createProductWithVariantsAction({
        modelCode: code, name: `${code} Shoe`, category: "Sandals", uom: "PAIR", hsnCode: "6403", gstRate: 5,
        customFields: {}, costPrice: 200, mrp: 600, sellingPrice: 500, wholesalePrice: 400, lowStockThreshold: 1,
        combinations: [{ size: "6" }, { size: "7" }, { size: "8" }],
        openingStock: { branchId: state.branch, quantity },
      });
      expect(made, JSON.stringify(made)).toMatchObject({ ok: true });
      return all(
        "SELECT v.id, v.sku, v.selling_price, p.name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.id = $1 ORDER BY v.sku",
        [(made as any).productId]
      );
    };
    const customer = async (name: string) => {
      const inv = await import("@/actions/inventory");
      await inv.createCustomerAction({ name, customerType: "retail", defaultDiscountPct: 0, creditLimit: 100000, creditDays: 30, stateCode: "27" });
      return (await one("SELECT id FROM customers WHERE name = $1", [name])).id as string;
    };
    const forCustomer = (id: string) => ({ customer_id: id, customer_snapshot: { name: "Integrity", state_code: "27" } });
    const actions = () => import("@/actions/billing");
    const saved = async (payload: Record<string, unknown>, editId?: string) => {
      const res = await (await actions()).saveBillAction(payload, editId);
      if (!res.ok) throw new Error(res.error);
      return res.id;
    };
    /** Returns part of a bill the way the return window does. */
    const giveBack = async (invoiceId: string, quantities: number[], extra: Record<string, unknown> = {}) => {
      const billing = await actions();
      const data = await billing.getInvoiceItemsForReturnAction(invoiceId);
      const lines = data.items
        .map((it, i) => ({ it, qty: quantities[i] ?? 0 }))
        .filter((l) => l.qty > 0);
      const share = (value: string, l: (typeof lines)[number]) => Number(((Number(value) * l.qty) / Number(l.it.qty)).toFixed(2));
      const total = Math.min(
        Math.round(lines.reduce((sum, l) => sum + share(l.it.line_total, l), 0)),
        Number(data.invoice!.grand_total) - Number(data.invoice!.returned_total)
      );
      return billing.returnBillAction({
        idempotency_key: crypto.randomUUID(),
        parent_invoice_id: invoiceId,
        taxable_amount: lines.reduce((sum, l) => sum + share(l.it.taxable_value, l), 0),
        cgst_amount: lines.reduce((sum, l) => sum + share(l.it.cgst, l), 0),
        sgst_amount: lines.reduce((sum, l) => sum + share(l.it.sgst, l), 0),
        igst_amount: lines.reduce((sum, l) => sum + share(l.it.igst, l), 0),
        grand_total: total,
        refund_paid: total,
        return_items: lines.map((l) => ({
          variant_id: l.it.variant_id, product_name: l.it.product_name, sku: l.it.sku, hsn_code: l.it.hsn_code, qty: l.qty,
          unit_price: Number(l.it.unit_price), taxable_value: share(l.it.taxable_value, l), gst_rate: Number(l.it.gst_rate),
          cgst: share(l.it.cgst, l), sgst: share(l.it.sgst, l), igst: share(l.it.igst, l), line_total: share(l.it.line_total, l),
        })),
        ...extra,
      });
    };

    it("keeps Normal Bill stock exact through edit, delete, restore and cancel", async () => {
      const r = await import("@/actions/bill-revisions");
      const trash = await import("@/actions/trash");
      const [v] = await product("INTEG-A", 50);
      const normal = (qty: number) => bill([{ v, qty }], { invoice_type: "estimate_bill_of_supply" });
      const id = await saved(await normal(3));
      expect(await stock(v.id)).toBe(47);
      await saved(await normal(5), id);
      expect(await stock(v.id), "editing a Normal Bill moves stock").toBe(45);
      for (let round = 0; round < 2; round++) {
        await r.deleteInvoiceAction(id);
        expect(await stock(v.id), `delete ${round}`).toBe(50);
        await trash.restoreTrashItemAction((await one("SELECT id FROM trash_items WHERE entity_id = $1", [id])).id);
        expect(await stock(v.id), `restore ${round}`).toBe(45);
      }
      await saved(await normal(2), id);
      expect(await stock(v.id)).toBe(48);
      const res = await (await actions()).cancelBillAction(id, "done");
      expect(res).toEqual({ ok: true });
      expect(await stock(v.id)).toBe(50);
    });

    it("keeps line order, bank payments and money received on account when a bill is edited", async () => {
      const billing = await actions();
      const money = await import("@/actions/party-ledger");
      const variants = await product("INTEG-B", 50);
      const lines = [variants[2], variants[0], variants[1]].map((v, i) => ({ v, qty: i + 1 }));
      const c = await customer("Integrity Edit");
      const payload = await bill(lines, forCustomer(c), { paid: 0 });
      const id = await saved(payload);
      const order = (await all("SELECT variant_id FROM invoice_items WHERE invoice_id = $1 ORDER BY line_no", [id])).map((x) => x.variant_id);
      expect(order, "printed in the order typed").toEqual(lines.map((l) => l.v.id));

      expect(await billing.receiveBillPaymentAction({ customerId: c, invoiceId: id, amount: 1000, mode: "bank_transfer" })).toEqual({ ok: true });
      await db.query("UPDATE invoice_payments SET paid_at = now() - interval '10 days' WHERE invoice_id = $1", [id]);
      await saved({ ...(await bill(lines, forCustomer(c), { paid: 1000 })), payments: [{ mode: "bank_transfer", amount: 1000 }] }, id);
      expect(await all("SELECT mode, amount::float AS amount, paid_at < now() - interval '9 days' AS old FROM invoice_payments WHERE invoice_id = $1", [id])).toEqual([
        { mode: "bank_transfer", amount: 1000, old: true },
      ]);
      expect(await customerDue(c)).toBe(2000);

      await money.recordPartyMoneyTransactionAction({ partyType: "customer", partyId: c, direction: "deduct", amount: 2000, mode: "upi" });
      expect(await customerDue(c)).toBe(0);
      await saved({ ...(await bill(lines, forCustomer(c), { paid: 1000 })), payments: [{ mode: "bank_transfer", amount: 1000 }] }, id);
      expect(await customerDue(c), "an unchanged edit does not bill the customer again").toBe(0);

      const twice = await billing.receiveBillPaymentAction({ customerId: c, invoiceId: id, amount: 500, mode: "cash" });
      expect(twice).toMatchObject({ ok: false, error: expect.stringContaining("owes only") });
    });

    it("returns a bill in parts for exactly what was paid, and never more", async () => {
      const [v] = await product("INTEG-C", 50);
      const c = await customer("Integrity Return");
      const id = await saved(await bill([{ v, qty: 4 }], forCustomer(c)));
      const first = await giveBack(id, [2]);
      expect(first, JSON.stringify(first)).toMatchObject({ ok: true });
      const second = await giveBack(id, [2]);
      expect(second, JSON.stringify(second)).toMatchObject({ ok: true });
      expect(await all("SELECT grand_total::float AS g, paid_amount::float AS refund, refund_mode FROM invoices WHERE parent_invoice_id = $1", [id])).toEqual([
        { g: 1000, refund: 1000, refund_mode: "cash" },
        { g: 1000, refund: 1000, refund_mode: "cash" },
      ]);
      expect(await stock(v.id)).toBe(50);
      expect(await giveBack(id, [1])).toMatchObject({ ok: false });

      const returnBill = (await one("SELECT id FROM invoices WHERE parent_invoice_id = $1 LIMIT 1", [id])).id;
      expect(await (await actions()).cancelBillAction(returnBill, "x")).toMatchObject({ ok: false, error: expect.stringContaining("return bill") });
      expect(await (await actions()).deleteBillAction(returnBill)).toMatchObject({ ok: false, error: expect.stringContaining("return bill") });
      expect(await stock(v.id)).toBe(50);
    });

    it("does not let a typed-in item be returned twice", async () => {
      const free = { id: null, name: "Repair charge", sku: null, selling_price: 100 };
      const id = await saved(await bill([{ v: free, qty: 1 }]));
      expect(await giveBack(id, [1])).toMatchObject({ ok: true });
      expect((await (await actions()).getInvoiceItemsForReturnAction(id)).items[0].already_returned).toBe(1);
      const again = await (await actions()).returnBillAction({
        parent_invoice_id: id, grand_total: 100, refund_paid: 100,
        return_items: [{ variant_id: null, product_name: "Repair charge", qty: 1, unit_price: 100, line_total: 100 }],
      });
      expect(again).toMatchObject({ ok: false });
    });

    it("gives the money back for goods already paid for on account", async () => {
      const money = await import("@/actions/party-ledger");
      const [v] = await product("INTEG-D", 20);
      const c = await customer("Integrity Account");
      const id = await saved(await bill([{ v, qty: 1 }], forCustomer(c), { paid: 0 }));
      await money.recordPartyMoneyTransactionAction({ partyType: "customer", partyId: c, direction: "deduct", amount: 500, mode: "cash" });
      expect(await giveBack(id, [1])).toMatchObject({ ok: true });
      expect((await one("SELECT paid_amount::float AS refund FROM invoices WHERE parent_invoice_id = $1", [id])).refund).toBe(500);
      expect(await customerDue(c)).toBe(0);
    });

    it("exchanges on the same kind of bill and tax", async () => {
      const [a, b] = await product("INTEG-E", 20);
      const normal = await saved(await bill([{ v: a, qty: 1 }], { invoice_type: "estimate_bill_of_supply" }));
      const exchanged = await giveBack(normal, [1], { refund_paid: 0, exchange_replacement: { variant_id: b.id, qty: 1 } });
      expect(exchanged, JSON.stringify(exchanged)).toMatchObject({ ok: true });
      const replacement = await one("SELECT invoice_type, grand_total::float AS g, cgst_amount::float AS tax FROM invoices WHERE id = $1", [(exchanged as any).exchangeInvoiceId]);
      expect(replacement).toEqual({ invoice_type: "estimate_bill_of_supply", g: 500, tax: 0 });
      expect([await stock(a.id), await stock(b.id)]).toEqual([20, 19]);

      const extra = await bill([{ v: a, qty: 1 }]);
      const exclusive = await saved({ ...extra, tax_mode: "exclusive", grand_total: 525, paid_amount: 525, payments: [{ mode: "cash", amount: 525 }] });
      const second = await giveBack(exclusive, [1], { refund_paid: 0, exchange_replacement: { variant_id: b.id, qty: 1 } });
      expect(second, JSON.stringify(second)).toMatchObject({ ok: true });
      expect((await one("SELECT grand_total::float AS g FROM invoices WHERE id = $1", [(second as any).exchangeInvoiceId])).g).toBe(525);
    });

    it("dates a held bill when it is finalised and names the product that ran out", async () => {
      const [v] = await product("INTEG-F", 2);
      const held = await saved(await bill([{ v, qty: 1 }], { is_draft: true }, { paid: 0 }));
      await db.query("UPDATE invoices SET created_at = now() - interval '5 days' WHERE id = $1", [held]);
      await saved(await bill([{ v, qty: 1 }], { draft_id: held }));
      expect((await one("SELECT created_at > now() - interval '1 hour' AS today FROM invoices WHERE id = $1", [held])).today).toBe(true);
      const res = await (await actions()).saveBillAction(await bill([{ v, qty: 9 }]));
      expect(res).toMatchObject({ ok: false, error: expect.stringContaining("Not enough stock for INTEG-F Shoe") });
    });

    it("counts refunds, dues received and supplier payments in the day-end cash", async () => {
      const billing = await actions();
      const money = await import("@/actions/party-ledger");
      const inv = await import("@/actions/inventory");
      const { ACTIVE_BRANCH_COOKIE } = await import("@/lib/auth/active-branch");
      const [v] = await product("INTEG-G", 5);
      await inv.adjustStockAction({ branchId: state.branch2, variantId: v.id, changeQty: 5, reason: "adjustment" });
      const c = await customer("Integrity Cash");
      jar.set(ACTIVE_BRANCH_COOKIE, `${state.tenant}:${state.branch2}`);
      const here = { ...forCustomer(c), branch_id: state.branch2 };
      const sale = await saved(await bill([{ v, qty: 2 }], here));
      await saved(await bill([{ v, qty: 1 }], here, { paid: 0 }));
      expect(await giveBack(sale, [1])).toMatchObject({ ok: true });
      expect(await customerDue(c)).toBe(500);
      await money.recordPartyMoneyTransactionAction({ partyType: "customer", partyId: c, direction: "deduct", amount: 100, mode: "cash" });
      await money.recordPartyMoneyTransactionAction({ partyType: "customer", partyId: c, direction: "deduct", amount: 40, mode: "upi" });
      await money.recordPartyMoneyTransactionAction({ partyType: "supplier", partyId: state.supplier, direction: "deduct", amount: 50, mode: "cash" });
      const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
      await billing.recordExpenseAction({ branchId: state.branch2, category: "Tea", amount: 30, mode: "cash", expenseDate: today });
      await billing.closeDayCashAction({ branchId: state.branch2, closeDate: today, countedCash: 520 });
      jar.delete(ACTIVE_BRANCH_COOKIE);
      // 1000 sale - 500 refund + 100 received - 50 paid out - 30 expense
      expect(await one("SELECT expected_cash::float AS expected, variance_cash::float AS variance FROM day_closes WHERE branch_id = $1", [state.branch2])).toEqual({ expected: 520, variance: 0 });
    });

    it("keeps stock, money owed and statements right through hundreds of random bill actions", async () => {
      const billing = await actions();
      const trash = await import("@/actions/trash");
      const { loadPartyLedger } = await import("@/lib/ledger/party-ledger");
      const { withTenantTx } = await import("@/lib/db");
      const variants = await product("INTEG-Z", 100000);
      const customers = [await customer("Random One"), await customer("Random Two")];
      let seed = 20261128;
      const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
      const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
      const pick = <T,>(list: T[]) => list[int(0, list.length - 1)];

      const build = async (extra: Record<string, unknown> = {}) => {
        const buyer = next() < 0.6 ? pick(customers) : null;
        const type = next() < 0.3 ? "estimate_bill_of_supply" : "sale";
        const lines = Array.from({ length: int(1, 3) }, (_, i) => ({ v: variants[(i + int(0, 2)) % 3], qty: int(1, 4), price: int(100, 900) }))
          .filter((line, i, list) => list.findIndex((l) => l.v.id === line.v.id) === i);
        const discountPct = next() < 0.3 ? int(1, 30) : 0;
        const probe = await bill(lines, { invoice_type: type }, { discountPct });
        const paid = !buyer || next() < 0.4 ? probe.grand_total : int(0, probe.grand_total);
        return bill(lines, { invoice_type: type, ...(buyer ? forCustomer(buyer) : {}), ...extra }, { discountPct, paid, mode: pick(["cash", "upi", "card"]) });
      };

      const active: string[] = [];
      const trashed: string[] = [];
      const done: Record<string, number> = {};
      const count = (what: string) => (done[what] = (done[what] ?? 0) + 1);

      const check = async (step: string) => {
        for (const v of variants) {
          const expected = await num(
            `SELECT 100000 - COALESCE(SUM(CASE WHEN i.invoice_type = 'return_credit_note' THEN -ii.qty ELSE ii.qty END), 0)
             FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
             WHERE ii.variant_id = $1 AND i.status NOT IN ('draft','cancelled')`,
            [v.id]
          );
          expect(await stock(v.id), `stock after ${step}`).toBe(expected);
        }
        expect(
          await all(
            `SELECT i.invoice_number, i.grand_total, i.paid_amount, i.due_amount,
                    (SELECT COALESCE(SUM(amount),0) FROM invoice_payments p WHERE p.invoice_id = i.id) AS payments
             FROM invoices i
             WHERE i.invoice_type <> 'return_credit_note' AND i.status NOT IN ('draft','cancelled')
               AND i.customer_id = ANY($1::uuid[])
               AND (i.paid_amount <> (SELECT COALESCE(SUM(amount),0) FROM invoice_payments p WHERE p.invoice_id = i.id)
                    OR i.due_amount > i.grand_total - i.paid_amount - i.credit_redeemed + 0.001
                    OR i.due_amount < 0)`,
            [customers]
          ),
          `bill money after ${step}`
        ).toEqual([]);
        for (const id of customers) {
          const owed = await customerDue(id);
          expect(
            await num("SELECT COALESCE(SUM(due_amount),0) FROM invoices WHERE customer_id = $1 AND status NOT IN ('draft','cancelled')", [id]),
            `dues after ${step}`
          ).toBeCloseTo(owed, 2);
          const statement = await withTenantTx({ tenantId: state.tenant, isPlatformAdmin: false }, (client) =>
            loadPartyLedger(client, state.tenant, "customer", id)
          );
          const balance = statement!.rows.reduce((sum, row) => sum + row.debit - row.credit, 0);
          const credit = await num("SELECT credit_balance FROM customers WHERE id = $1", [id]);
          expect(balance, `statement after ${step}`).toBeCloseTo(owed - credit, 2);
        }
      };

      for (let step = 0; step < 300; step++) {
        const roll = next();
        const target = active.length ? pick(active) : null;
        let label = "create";
        if (!target || roll < 0.35) {
          active.push(await saved(await build()));
        } else if (roll < 0.55) {
          label = "edit";
          const res = await billing.saveBillAction(await build(), target);
          if (!res.ok) expect(res.error).toMatch(/Return|Cancelled/i);
          else count("edit");
        } else if (roll < 0.65) {
          label = "delete";
          const res = await billing.deleteBillAction(target);
          if (res.ok) {
            active.splice(active.indexOf(target), 1);
            trashed.push(target);
            count("delete");
          } else expect(res.error).toMatch(/Return/i);
        } else if (roll < 0.73 && trashed.length) {
          label = "restore";
          const id = trashed.splice(int(0, trashed.length - 1), 1)[0];
          await trash.restoreTrashItemAction((await one("SELECT id FROM trash_items WHERE entity_id = $1", [id])).id);
          active.push(id);
          count("restore");
        } else if (roll < 0.8) {
          label = "cancel";
          const res = await billing.cancelBillAction(target, "random");
          if (res.ok) {
            active.splice(active.indexOf(target), 1);
            count("cancel");
          } else expect(res.error).toMatch(/credit notes|already/i);
        } else if (roll < 0.92) {
          label = "return";
          const bill = await one("SELECT invoice_type, status FROM invoices WHERE id = $1", [target]);
          if (bill.invoice_type === "sale" && bill.status !== "cancelled") {
            const data = await billing.getInvoiceItemsForReturnAction(target);
            const quantities = data.items.map((it) => int(0, Math.max(0, Number(it.qty) - it.already_returned)));
            if (quantities.some((q) => q > 0)) {
              const credit = Boolean(data.invoice!.customer_id) && next() < 0.5;
              const res = await giveBack(target, quantities, credit ? { refund_paid: 0, credit_to_balance: 1_000_000 } : {});
              expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
              count("return");
            }
          }
        } else {
          label = "receive";
          const bill = await one("SELECT customer_id, due_amount::float AS due, status FROM invoices WHERE id = $1", [target]);
          if (bill.due > 0 && bill.status !== "cancelled") {
            const amount = int(1, Math.floor(bill.due) || 1);
            const res = await billing.receiveBillPaymentAction({ customerId: bill.customer_id, invoiceId: target, amount: Math.min(amount, bill.due), mode: "cash" });
            expect(res, JSON.stringify(res)).toEqual({ ok: true });
            count("receive");
          }
        }
        if (step % 10 === 9 || step > 280) await check(`step ${step} (${label})`);
      }
      await check("the end");
      for (const what of ["edit", "delete", "restore", "cancel", "return", "receive"]) {
        expect(done[what] ?? 0, `${what} actually ran`).toBeGreaterThan(3);
      }
    }, 240_000);
  });

  describe("a shop that never stops growing", () => {
    it("keeps numbering bills after the 9,999th of the year", async () => {
      const inv = await import("@/actions/inventory");
      const made = await inv.createProductWithVariantsAction({
        modelCode: "MANY-1", name: "Many Bills Shoe", category: "Sandals", uom: "PAIR", hsnCode: "6403", gstRate: 5,
        customFields: {}, costPrice: 100, mrp: 300, sellingPrice: 250, wholesalePrice: 200, lowStockThreshold: 1,
        combinations: [{ size: "7" }], openingStock: { branchId: state.branch, quantity: 1000 },
      });
      const v = await one(
        "SELECT v.id, v.sku, v.selling_price, p.name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.id = $1",
        [(made as any).productId]
      );
      const billing = await import("@/actions/billing");
      const numbers: string[] = [];
      for (const type of ["sale", "estimate_bill_of_supply"]) {
        await billing.createOrFinalizeInvoiceAction(await bill([{ v, qty: 1 }], { invoice_type: type }));
        for (const last of [9998, 99998, 999998]) {
          await db.query("UPDATE branch_counters SET last_seq = $1 WHERE branch_id = $2 AND doc_type = $3", [
            last, state.branch, type === "sale" ? "sale" : "estimate",
          ]);
          for (let i = 0; i < 3; i++) {
            const res = await billing.saveBillAction(await bill([{ v, qty: 1 }], { invoice_type: type }));
            if (!res.ok) throw new Error(res.error);
            numbers.push((await one("SELECT invoice_number FROM invoices WHERE id = $1", [res.id])).invoice_number);
          }
        }
      }
      expect(new Set(numbers).size, numbers.join()).toBe(numbers.length);
      for (const number of numbers) expect(number.length, number).toBeLessThanOrEqual(16);
      for (const tail of ["9999", "10000", "10001", "100000", "1000001"]) {
        expect(numbers.some((n) => n.endsWith(tail)), `${tail} in ${numbers.join()}`).toBe(true);
      }
    });

    /** A fingerprint of every row and every photo. */
    const fingerprint = async () => {
      const { RESTORE_TABLE_ORDER } = await import("@/lib/backups/restorer");
      const { localListObjectsByPrefix } = await import("@/lib/storage/local-storage");
      const out: Record<string, string> = {};
      for (const table of RESTORE_TABLE_ORDER) {
        const row = await one(
          `SELECT COUNT(*) || ' ' || COALESCE(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') AS f FROM public.${table} t`
        );
        out[table] = row.f;
      }
      for (const file of localListObjectsByPrefix("public", "", Number.MAX_SAFE_INTEGER)) out[file.key] = String(file.size);
      return out;
    };
    const post = async (body: Buffer | { action: string }) => {
      const { POST } = await import("@/app/api/desktop/backup/route");
      const req = Buffer.isBuffer(body)
        ? new NextRequest(`${BASE}/api/desktop/backup`, {
            method: "POST",
            body: new Uint8Array(body),
            headers: { host: "127.0.0.1:3000", origin: BASE, "content-type": "application/octet-stream" },
          })
        : request("/api/desktop/backup", { method: "POST", body });
      const res = await call(POST as any, req);
      return { status: res.status, ...(await res.json()) };
    };

    it("brings every row, date and photo back from a backup file of any size", async () => {
      const fs = await import("fs");
      const { localDeleteObject, localListObjectsByPrefix } = await import("@/lib/storage/local-storage");
      const before = await fingerprint();
      const saved = await post({ action: "backup_local" });
      expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
      const { resolveLocalBackup } = await import("@/lib/backups/desktop-backup");
      const file = fs.readFileSync(resolveLocalBackup(saved.filename)!);
      expect(file.subarray(0, 6).toString()).toBe("NXBK02");

      const photoKey = localListObjectsByPrefix("public", "", 1)[0].key;
      localDeleteObject("public", photoKey);
      await db.query("UPDATE customers SET name = name || ' changed'");
      await db.query("DELETE FROM expenses");

      const damaged = Buffer.from(file);
      damaged[Math.floor(damaged.length / 2)] ^= 1;
      const changed = await fingerprint();
      for (const broken of [damaged, file.subarray(0, file.length - 100)]) {
        const res = await post(broken as Buffer);
        expect(res.status).toBe(500);
        expect(res.error).toMatch(/corrupted/);
      }
      expect(await fingerprint(), "a damaged file changes nothing").toEqual(changed);

      const restored = await post(file);
      expect(restored, JSON.stringify(restored)).toMatchObject({ ok: true });
      expect(await fingerprint()).toEqual(before);
    }, 120_000);

    it("still restores a backup made by an older version, with the same dates", async () => {
      const { encryptBackupBundle } = await import("@/lib/backups/desktop-backup");
      const { RESTORE_TABLE_ORDER } = await import("@/lib/backups/restorer");
      // Exactly how version 1.4 read the database.
      const tables: Record<string, any[]> = {};
      for (const table of RESTORE_TABLE_ORDER) tables[table] = await all(`SELECT * FROM public.${table}`);
      // Versions before 1.6.0 saved every shop as a web app shop.
      for (const t of tables.tenants) t.app_channel = "web";
      const dates = () =>
        all("SELECT 'e' AS k, id::text, expense_date::text AS d FROM expenses UNION ALL SELECT 'c', id::text, close_date::text FROM day_closes ORDER BY 1, 2");
      const before = await dates();
      expect(before.length).toBeGreaterThan(1);
      const old = encryptBackupBundle({
        version: 1, createdAt: new Date().toISOString(), machineId: "test", tables, assets: [],
      } as any);
      await db.query("DELETE FROM expenses");
      const restored = await post(old);
      expect(restored, JSON.stringify(restored)).toMatchObject({ ok: true });
      expect(await dates()).toEqual(before);
      expect(
        await all("SELECT DISTINCT app_channel FROM tenants"),
        "the web app's bill limit must not stop billing on this PC"
      ).toEqual([{ app_channel: "desktop" }]);
    }, 120_000);
  });

  describe("the web app and the Windows app stay apart", () => {
    const slug = async () => (await one("SELECT slug FROM tenants WHERE id = $1", [state.tenant])).slug as string;
    const used = () => num("SELECT storage_used_bytes FROM tenants WHERE id = $1", [state.tenant]);
    const enquiry = async (shop: string) => {
      const { POST } = await import("@/app/api/public/storefront-enquiry/route");
      return call(POST as any, request("/api/public/storefront-enquiry", { method: "POST", body: { slug: shop, customerName: "Buyer", customerContact: "9000000123" } }));
    };

    it("has no online shop inside the Windows app, but still makes the PDF catalogue", async () => {
      await applyLicence();
      const { proxy } = await import("@/proxy");
      const shop = await slug();
      for (const path of [`/s/${shop}`, `/s/${shop}/catalogue`]) {
        const res = await proxy(request(path));
        expect(new URL(res.headers.get("location")!).pathname, path).toBe("/start");
      }
      expect((await proxy(request("/api/public/storefront-enquiry", { method: "POST" }))).status).toBe(404);
      expect((await proxy(request(`/api/public/catalogue/${shop}?download=1`))).headers.get("location")).toBeNull();
      const { default: EnquiriesPage } = await import("@/app/dashboard/enquiries/page");
      await expect(EnquiriesPage()).rejects.toThrow("REDIRECT /dashboard");
    });

    it("shows an online shop on the web only while the business uses the web app", async () => {
      const shop = await slug();
      const catalogue = await import("@/app/api/public/catalogue/[slug]/route");
      const download = () => call(catalogue.GET as any, request(`/api/public/catalogue/${shop}?download=1`), params({ slug: shop }));
      const { default: ShopPage } = await import("@/app/s/[slug]/page");
      const { default: CataloguePage } = await import("@/app/s/[slug]/catalogue/page");
      const pages = () => [
        ShopPage({ params: Promise.resolve({ slug: shop }) }),
        CataloguePage({ params: Promise.resolve({ slug: shop }), searchParams: Promise.resolve({}) }),
      ];
      const target = process.env.DEPLOYMENT_TARGET;
      try {
        process.env.DEPLOYMENT_TARGET = "cloudflare";
        await db.query("UPDATE tenants SET app_channel = 'desktop' WHERE id = $1", [state.tenant]);
        expect((await download()).status, "Windows business: catalogue").toBe(404);
        expect((await enquiry(shop)).status, "Windows business: enquiry").toBe(404);
        for (const page of pages()) await expect(page).rejects.toThrow("NOTFOUND");

        await db.query("UPDATE tenants SET app_channel = 'web' WHERE id = $1", [state.tenant]);
        expect((await download()).status, "web business: catalogue").toBe(200);
        expect((await enquiry(shop)).status, "web business: enquiry").toBe(200);
        for (const page of pages()) await expect(page).resolves.toBeTruthy();
      } finally {
        process.env.DEPLOYMENT_TARGET = target;
        await db.query("UPDATE tenants SET app_channel = 'desktop' WHERE id = $1", [state.tenant]);
      }
    }, 60_000);

    it("counts a supplier bill photo once towards storage, and takes only this shop's photos", async () => {
      const { POST } = await import("@/app/api/storage/presign/route");
      const res = await call(POST as any, request("/api/storage/presign", { method: "POST", body: { purpose: "purchase_bill", hash: "quota0001", contentLength: 4321, contentType: "image/jpeg" } }));
      const { key } = await res.json();
      const inv = await import("@/actions/inventory");
      const buy = (billNumber: string, billImageKey: string) =>
        inv.recordPurchaseAction({
          supplierId: state.supplier, branchId: state.branch, billNumber, purchaseType: "finished_goods",
          itcCgst: 0, itcSgst: 0, itcIgst: 0, paidAmount: 0, billImageKey,
          items: [{ variant_id: state.v7.id, item_description: "Sandal", qty: 1, unit_cost: 200, gst_rate: 5, line_total: 200 }],
        } as any);
      const before = await used();
      expect(await buy("QUOTA-1", key)).toMatchObject({ ok: true });
      expect(await used()).toBe(before + 4321);
      expect(await buy("QUOTA-2", key)).toMatchObject({ ok: true });
      expect(await used(), "the same photo again").toBe(before + 4321);
      expect(await buy("QUOTA-3", `public/${crypto.randomUUID()}/purchase-bills/bill-other.webp`)).toMatchObject({ ok: false });
    });
  });

  describe("the online catalogue a Windows shop publishes", () => {
    const CLOUD = "http://127.0.0.1:3999";
    const bucket = new Map<string, Buffer>();
    const keys = () => [...bucket.keys()].filter((k) => k.includes("/online/"));
    const saved = () => num("SELECT COALESCE(jsonb_array_length(items), 0) FROM online_catalogues WHERE tenant_id = $1", [state.tenant]);
    const age = () => db.query("UPDATE online_catalogues SET published_at = now() - interval '10 minutes'");
    const shopSet = (sql: string, ...values: unknown[]) => db.query(`UPDATE tenants SET ${sql} WHERE id = $1`, [state.tenant, ...values]);
    const visible = async () => {
      const { loadPublicOnlineCatalogue } = await import("@/lib/online-catalogue/server");
      const slug = (await one("SELECT slug FROM tenants WHERE id = $1", [state.tenant])).slug;
      return (await loadPublicOnlineCatalogue(slug))?.catalogue.items.length ?? null;
    };
    const publish = async () =>
      (await import("@/actions/online-catalogue")).publishOnlineCatalogueAction({ title: "Our Range", whatsapp: "+91 90000 00001", prices: ["retail"], showDescription: true });
    const status = async () => (await import("@/actions/online-catalogue")).getOnlineCatalogueStatusAction();

    /** The website: the same code, in web mode, with a small stand-in for photo storage. */
    async function withWebsite(run: () => Promise<void>) {
      const { createServer } = await import("http");
      const server = createServer((req, res) => {
        const key = decodeURIComponent(new URL(req.url!, "http://x").pathname.slice(1));
        if (req.method === "PUT") {
          const parts: Buffer[] = [];
          req.on("data", (c) => parts.push(c));
          req.on("end", () => {
            bucket.set(key, Buffer.concat(parts));
            res.writeHead(200, { ETag: '"x"' }).end();
          });
          return;
        }
        if (req.method === "DELETE") {
          bucket.delete(key);
          return void res.writeHead(204).end();
        }
        const file = bucket.get(key);
        if (!file) return void res.writeHead(404).end();
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": file.length }).end(req.method === "HEAD" ? undefined : file);
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      const port = (server.address() as { port: number }).port;
      const before = { ...process.env };
      Object.assign(process.env, {
        NEXUS_CLOUD_URL: CLOUD, S3_ENDPOINT: `http://127.0.0.1:${port}`, S3_ACCESS_KEY_ID: "test", S3_SECRET_ACCESS_KEY: "test",
        S3_BUCKET_PUBLIC: "nexus-public", S3_BUCKET_PRIVATE: "nexus-private", S3_PUBLIC_URL: `http://127.0.0.1:${port}/nexus-public`,
      });
      const realFetch = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: any, init?: any) => {
        if (!String(input).startsWith(`${CLOUD}/api/desktop-cloud/catalogue`)) return realFetch(input, init);
        const { POST } = await import("@/app/api/desktop-cloud/catalogue/route");
        const target = process.env.DEPLOYMENT_TARGET;
        process.env.DEPLOYMENT_TARGET = "cloudflare";
        try {
          return await POST(new NextRequest(String(input), { method: "POST", body: init.body, headers: { "content-type": "application/json" } }));
        } finally {
          process.env.DEPLOYMENT_TARGET = target;
        }
      });
      try {
        await run();
      } finally {
        vi.unstubAllGlobals();
        for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
        Object.assign(process.env, before);
        server.close();
      }
    }

    it("publishes within the Super Admin's rules and disappears when they change", async () => {
      await applyLicence();
      const { getMachineId } = await import("@/lib/licensing/machine-id");
      const { writeCloudLink } = await import("@/lib/licensing/cloud-link-file");
      const { hashDeviceToken, newDeviceToken } = await import("@/lib/desktop-cloud/server");
      const token = newDeviceToken();
      await shopSet(
        "app_channel = 'desktop', kyc_status = 'approved', tier = 'tier_4', feature_overrides = '{}', access_blocked = false, status = 'active', amc_renewal_date = current_date + 100, grace_until = NULL, online_catalogue_limit = 50, desktop_machine_id = $2, desktop_device_token_hash = $3",
        getMachineId(), hashDeviceToken(token)
      );
      writeCloudLink({ deviceToken: token, email: "owner@test.shop", kycStatus: "approved", contact: null, notice: null, lastCheckedAt: null });

      const products = await all<{ id: string }>("SELECT id FROM products WHERE tenant_id = $1 AND is_active = true ORDER BY model_code LIMIT 3", [state.tenant]);
      await db.query("UPDATE products SET is_published_web = false, primary_image_key = NULL, gallery_keys = '{}' WHERE tenant_id = $1", [state.tenant]);
      await db.query("UPDATE products SET is_published_web = true WHERE id = ANY($1::uuid[])", [products.map((p) => p.id)]);
      const sharp = (await import("sharp")).default;
      const picture = await sharp({ create: { width: 60, height: 40, channels: 3, background: { r: 10, g: 90, b: 200 } } }).jpeg().toBuffer();
      const { localUploadBuffer } = await import("@/lib/storage/local-storage");
      const imageKey = `public/${state.tenant}/products/online01.webp`;
      localUploadBuffer("public", imageKey, picture);
      await db.query("UPDATE products SET primary_image_key = $2, gallery_keys = ARRAY[$2] WHERE id = $1", [products[0].id, imageKey]);

      await withWebsite(async () => {
        // Photos that are uploaded but never published are limited too.
        await shopSet("online_catalogue_limit = 1");
        const { onlineCatalogueCloud } = await import("@/lib/licensing/cloud-link");
        const prepare = (letter: string) =>
          onlineCatalogueCloud({ action: "prepare", photos: [{ hash: letter.repeat(32), type: "image/jpeg", bytes: 1000 }] });
        await prepare("a");
        await prepare("b");
        await expect(prepare("c")).rejects.toThrow("waiting to be published");
        await db.query("DELETE FROM pending_uploads WHERE key LIKE '%/online/%'");
        await shopSet("online_catalogue_limit = 50");

        const first = await status();
        expect(first, JSON.stringify(first)).toMatchObject({ ok: true, status: { allowed: true, limit: 50, published: null } });

        const done = await publish();
        expect(done, JSON.stringify(done)).toMatchObject({ ok: true, count: 3, withoutPhoto: 2 });
        expect(await saved()).toBe(3);
        expect(keys()).toHaveLength(1);
        expect(await num("SELECT COUNT(*) FROM pending_uploads WHERE key LIKE '%/online/%'")).toBe(0);
        expect(await visible()).toBe(3);
        expect(await publish(), "too soon").toMatchObject({ ok: false, error: expect.stringContaining("wait a minute") });
        const online = async () =>
          (await one("SELECT items FROM online_catalogues WHERE tenant_id = $1", [state.tenant])).items as any[];
        expect((await online()).every((i) => i.prices.every((p: any) => p.kind === "retail"))).toBe(true);

        const { publishOnlineCatalogueAction } = await import("@/actions/online-catalogue");
        await db.query("UPDATE products SET description = 'Soft sole sandal' WHERE id = $1", [products[0].id]);
        await age();
        expect(
          await publishOnlineCatalogueAction({ title: "Our Range", whatsapp: "919000000001", prices: [], showDescription: true })
        ).toMatchObject({ ok: true });
        let items = await online();
        expect(items.every((i) => i.price === null && i.prices.length === 0), JSON.stringify(items)).toBe(true);
        expect(items.map((i) => i.description)).toContain("Soft sole sandal");

        await age();
        expect(
          await publishOnlineCatalogueAction({ title: "Our Range", whatsapp: "919000000001", prices: ["cost", "mrp"], showDescription: false })
        ).toMatchObject({ ok: true });
        items = await online();
        expect(items.flatMap((i) => i.prices.map((p: any) => p.kind)).sort()).toContain("cost");
        expect(items.every((i) => i.description === null && i.price === (i.prices.find((p: any) => p.kind === "mrp")?.amount ?? null))).toBe(true);

        // A lower cap shortens the public page at once and refuses a longer publish.
        await age();
        await shopSet("online_catalogue_limit = 2");
        expect(await visible()).toBe(2);
        expect(await publish()).toMatchObject({ ok: false, error: expect.stringContaining("holds up to 2") });
        await shopSet("online_catalogue_limit = 0");
        expect(await visible()).toBeNull();
        await shopSet("online_catalogue_limit = 50");

        for (const [change, undo] of [
          [`feature_overrides = '{"public_website_cms": false}'`, "feature_overrides = '{}'"],
          ["tier = 'tier_3'", "tier = 'tier_4'"],
          ["access_blocked = true", "access_blocked = false"],
          ["amc_renewal_date = current_date - 10", "amc_renewal_date = current_date + 100"],
          ["app_channel = 'web'", "app_channel = 'desktop'"],
        ]) {
          await shopSet(change);
          expect(await visible(), change).toBeNull();
          expect(await publish(), change).toMatchObject({ ok: false });
          await shopSet(undo);
        }
        // The Super Admin can switch it on for a lower tier.
        await shopSet(`tier = 'tier_3', feature_overrides = '{"public_website_cms": true}'`);
        expect(await visible()).toBe(3);
        await shopSet("tier = 'tier_4', feature_overrides = '{}'");

        const removed = await (await import("@/actions/online-catalogue")).unpublishOnlineCatalogueAction();
        expect(removed).toMatchObject({ ok: true });
        expect(await saved()).toBe(0);
        expect(keys(), "photos removed with it").toHaveLength(0);
        expect(await visible()).toBeNull();

        await shopSet("desktop_device_token_hash = 'someone-else'");
        expect(await status(), "an unlinked PC").toMatchObject({ ok: false, error: expect.stringContaining("not linked") });
      });
    }, 120_000);
  });

  describe("the prices a catalogue shows", () => {
    // Amounts that appear nowhere else in a PDF.
    const AMOUNT = { mrp: "888.81", retail: "555.52", wholesale: "333.33", cost: "111.14" };
    type Kind = keyof typeof AMOUNT;
    /** The words printed in a PDF. */
    const words = async (res: Response) => {
      expect(res.status).toBe(200);
      const { inflateSync } = await import("zlib");
      const raw = Buffer.from(await res.arrayBuffer());
      const text = raw.toString("latin1");
      let out = "";
      for (const found of text.matchAll(/stream\r?\n/g)) {
        const from = found.index + found[0].length;
        const to = text.indexOf("endstream", from);
        try {
          const page = inflateSync(raw.subarray(from, to)).toString("latin1");
          for (const block of page.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
            for (const hex of block[1].matchAll(/<([0-9a-fA-F]+)>/g)) out += Buffer.from(hex[1], "hex").toString("latin1");
            out += "\n";
          }
        } catch {
          // Pictures and fonts are not words.
        }
      }
      return out;
    };
    const shown = (text: string) => (Object.keys(AMOUNT) as Kind[]).filter((k) => text.includes(AMOUNT[k])).sort();
    const save = async (prices: Kind[]) =>
      (await import("@/actions/storefront")).updateCatalogueSettingsAction({
        catalogue_prices: prices, whatsapp_number: "919000000001",
        show_sizes: true, show_brand: true, show_description: true, show_carton_info: true,
      });

    it("prints only the chosen prices, and a visitor cannot ask for others", async () => {
      await applyLicence();
      const inv = await import("@/actions/inventory");
      const made = await inv.createProductWithVariantsAction({
        modelCode: "PRICE-1", name: "Price Shoe", category: "Sandals", uom: "PAIR", hsnCode: "6403", gstRate: 5, customFields: {},
        costPrice: Number(AMOUNT.cost), mrp: Number(AMOUNT.mrp), sellingPrice: Number(AMOUNT.retail),
        wholesalePrice: Number(AMOUNT.wholesale), lowStockThreshold: 1,
        combinations: [{ size: "6" }], openingStock: { branchId: state.branch, quantity: 1 },
      });
      const product = (made as any).productId;
      await db.query("UPDATE products SET is_new_arrival = false WHERE tenant_id = $1", [state.tenant]);
      await db.query("UPDATE products SET is_new_arrival = true, description = 'Soft sole sandal' WHERE id = $1", [product]);

      const shop = (await one("SELECT slug FROM tenants WHERE id = $1", [state.tenant])).slug as string;
      const route = await import("@/app/api/public/catalogue/[slug]/route");
      const download = (query = "") =>
        call(route.GET as any, request(`/api/public/catalogue/${shop}?new_only=1${query}`), params({ slug: shop }));
      const asVisitor = async <T>(run: () => Promise<T>) => {
        const mine = new Map(jar);
        jar.clear();
        try {
          return await run();
        } finally {
          for (const [k, v] of mine) jar.set(k, v);
        }
      };

      await save(["mrp", "wholesale"]);
      expect(shown(await words(await download()))).toEqual(["mrp", "wholesale"]);
      // The signed-in shop may download other prices without saving them.
      const own = await download("&prices=cost,retail");
      expect(own.headers.get("cache-control")).toContain("no-store");
      expect(shown(await words(own))).toEqual(["cost", "retail"]);
      // Anyone else gets the saved prices, whatever the address says.
      for (const ask of ["&prices=cost,retail", "&price=wholesale", "&prices=none"]) {
        expect(shown(await words(await asVisitor(() => download(ask)))), ask).toEqual(["mrp", "wholesale"]);
      }

      await save([]);
      const bare = await words(await download());
      expect(shown(bare)).toEqual([]);
      expect(bare).toContain("Price Shoe");
      expect(bare).toContain("Soft sole sandal");
      expect(shown(await words(await asVisitor(() => download("&prices=cost"))))).toEqual([]);

      await save(["mrp", "retail", "wholesale", "cost"]);
      expect(shown(await words(await download()))).toEqual(["cost", "mrp", "retail", "wholesale"]);

      // The dashboard's own PDF follows the same choice.
      const docs = await import("@/app/api/documents/[type]/[id]/route");
      const mine = await call(
        docs.GET as any,
        request(`/api/documents/catalogue/${state.tenant}?new_only=1&prices=retail`),
        params({ type: "catalogue", id: state.tenant })
      );
      expect(shown(await words(mine))).toEqual(["retail"]);

      // The shared page sends the browser only the saved prices.
      await save(["retail"]);
      const target = process.env.DEPLOYMENT_TARGET;
      try {
        process.env.DEPLOYMENT_TARGET = "cloudflare";
        await db.query("UPDATE tenants SET app_channel = 'web' WHERE id = $1", [state.tenant]);
        const { default: CataloguePage } = await import("@/app/s/[slug]/catalogue/page");
        const page: any = await CataloguePage({
          params: Promise.resolve({ slug: shop }),
          searchParams: Promise.resolve({ new_only: "1", price: "wholesale", prices: "cost" } as any),
        });
        const item = page.props.items.find((i: any) => i.model_code === "PRICE-1");
        expect(item.prices).toEqual([{ kind: "retail", amount: Number(AMOUNT.retail) }]);
        expect(item.description).toBe("Soft sole sandal");
        for (const kind of ["cost", "mrp", "wholesale"] as const) {
          expect(JSON.stringify(page.props), kind).not.toContain(AMOUNT[kind]);
        }
      } finally {
        process.env.DEPLOYMENT_TARGET = target;
        await db.query("UPDATE tenants SET app_channel = 'desktop' WHERE id = $1", [state.tenant]);
      }

      // Saving the website or enquiry settings keeps the catalogue's choice.
      await (await import("@/actions/enquiries")).updateEnquirySettingsAction({ enquiryChannel: "both", whatsappNumber: "919000000001" });
      await (await import("@/actions/storefront")).updateStorefrontConfigAction({
        price_display: "hide", whatsapp_number: "919000000001", hero_title: "New Arrivals", hero_subtitle: "",
      });
      const cfg = (await one("SELECT storefront_config FROM tenants WHERE id = $1", [state.tenant])).storefront_config;
      expect(cfg.catalogue_prices).toEqual(["retail"]);
    }, 120_000);
  });

  describe("the daily clean-up", () => {
    it("removes abandoned uploads but never a photo something still shows", async () => {
      const { localUploadBuffer, localHeadObject } = await import("@/lib/storage/local-storage");
      const base = `public/${state.tenant}`;
      const product = (await one("SELECT id FROM products WHERE tenant_id = $1 LIMIT 1", [state.tenant])).id;
      const supplierBill = (await one("SELECT notes FROM purchase_orders WHERE tenant_id = $1 AND notes LIKE '%[bill_img:%' LIMIT 1", [state.tenant])).notes;
      const kept = [
        `${base}/products/in-use.webp`,
        `${base}/products/in-use_thumb.webp`,
        /\[bill_img:([^\]]+)\]/.exec(supplierBill)![1],
      ];
      const abandoned = `${base}/products/abandoned.webp`;
      await db.query("UPDATE products SET primary_image_key = $2, gallery_keys = ARRAY[$2] WHERE id = $1", [product, kept[0]]);
      for (const key of [...kept, abandoned]) {
        localUploadBuffer("public", key, Buffer.from("x"));
        await db.query(
          `INSERT INTO pending_uploads (tenant_id, bucket, key, expected_bytes, created_at)
           VALUES ($1, 'public', $2, 1, now() - interval '2 days')
           ON CONFLICT (key) DO UPDATE SET created_at = EXCLUDED.created_at`,
          [state.tenant, key]
        );
      }
      const { runHousekeeping } = await import("@/lib/backups/exporter");
      await runHousekeeping();
      for (const key of kept) expect(localHeadObject("public", key).exists, key).toBe(true);
      expect(localHeadObject("public", abandoned).exists).toBe(false);
      expect(await num("SELECT COUNT(*) FROM pending_uploads WHERE created_at < now() - interval '1 day'")).toBe(0);
    });
  });

  describe("the web app's yearly bill limit", () => {
    const shopSet = (sql: string, ...values: unknown[]) => db.query(`UPDATE tenants SET ${sql} WHERE id = $1`, [state.tenant, ...values]);
    const used = () => num("SELECT public.bills_used_this_year(id) FROM tenants, LATERAL (SELECT set_config('app.is_platform_admin', 'true', true)) a WHERE id = $1", [state.tenant]);
    const limitNow = async () =>
      (await one("SELECT set_config('app.is_platform_admin', 'true', false), public.bill_limit($1) AS n", [state.tenant])).n as number | null;
    const refused = { ok: false, error: expect.stringContaining("Bill limit reached") };

    it("has no limit in the Windows app, and the plan's number on the web", async () => {
      await applyLicence();
      const { TIER_META } = await import("@/lib/constants/saas");
      await shopSet("app_channel = 'desktop', max_bills_per_year = 0");
      expect(await limitNow(), "Windows shops are never limited").toBeNull();
      await shopSet("app_channel = 'web', max_bills_per_year = NULL");
      try {
        for (const [tier, meta] of Object.entries(TIER_META)) {
          await shopSet("tier = $2", tier);
          expect(await limitNow(), tier).toBe(meta.maxBillsPerYear);
        }
      } finally {
        await shopSet("tier = 'tier_4', app_channel = 'desktop'");
      }
    });

    it("stops new bills at the limit while returns, exchanges, edits and offline bills keep working", async () => {
      await applyLicence();
      const inv = await import("@/actions/inventory");
      const billing = await import("@/actions/billing");
      const made = await inv.createProductWithVariantsAction({
        modelCode: "CAP-1", name: "Cap Shoe", category: "Sandals", uom: "PAIR", hsnCode: "6403", gstRate: 5, customFields: {},
        costPrice: 100, mrp: 600, sellingPrice: 500, wholesalePrice: 400, lowStockThreshold: 1,
        combinations: [{ size: "6" }, { size: "7" }], openingStock: { branchId: state.branch, quantity: 40 },
      });
      const [v, other] = await all(
        "SELECT v.id, v.sku, v.selling_price, p.name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.id = $1 ORDER BY v.sku",
        [(made as any).productId]
      );
      const one_ = (extra: Record<string, unknown> = {}) => bill([{ v, qty: 1 }], extra);
      await shopSet("app_channel = 'web', max_bills_per_year = NULL");
      try {
        const start = await used();
        await shopSet("max_bills_per_year = $2", start + 3);
        const draft = await billing.saveBillAction(await one_({ is_draft: true }));
        expect(draft, "holding a bill does not use one").toMatchObject({ ok: true });
        expect(await used()).toBe(start);

        const gst = await billing.saveBillAction(await one_());
        const normal = await billing.saveBillAction(await one_({ invoice_type: "estimate_bill_of_supply" }));
        const third = await billing.saveBillAction(await one_());
        for (const res of [gst, normal, third]) expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
        expect(await used()).toBe(start + 3);

        const stockBefore = await stock(v.id);
        expect(await billing.saveBillAction(await one_())).toMatchObject(refused);
        expect(await billing.saveBillAction(await one_({ invoice_type: "estimate_bill_of_supply" }))).toMatchObject(refused);
        expect(await billing.saveBillAction(await one_({ draft_id: (draft as any).id })), "finishing a held bill").toMatchObject(refused);
        expect(
          await billing.saveBillAction(await one_({ offline: { device_id: crypto.randomUUID(), device_seq: 99 } })),
          "a browser cannot pretend the bill was made offline"
        ).toMatchObject(refused);
        expect(await used(), "a refused bill uses nothing").toBe(start + 3);
        expect(await stock(v.id)).toBe(stockBefore);
        expect((await one("SELECT status FROM invoices WHERE id = $1", [(draft as any).id])).status).toBe("draft");

        // Editing is not a new bill, and cancelling or deleting does not make room.
        expect(await billing.saveBillAction(await bill([{ v, qty: 2 }]), (third as any).id)).toMatchObject({ ok: true });
        expect(await billing.cancelBillAction((normal as any).id, "wrong")).toMatchObject({ ok: true });
        expect(await billing.deleteBillAction((third as any).id)).toMatchObject({ ok: true });
        expect(await billing.saveBillAction(await one_())).toMatchObject(refused);

        // A return, and an exchange with its replacement bill, still go through.
        const item = await one("SELECT * FROM invoice_items WHERE invoice_id = $1", [(gst as any).id]);
        const exchange = await billing.processReturnOrExchangeAction({
          idempotency_key: crypto.randomUUID(), parent_invoice_id: (gst as any).id,
          taxable_amount: Number(item.taxable_value), cgst_amount: Number(item.cgst), sgst_amount: Number(item.sgst), igst_amount: 0,
          grand_total: 500, refund_paid: 0,
          return_items: [{ variant_id: item.variant_id, product_name: item.product_name, sku: item.sku, hsn_code: item.hsn_code, qty: 1,
            unit_price: 500, taxable_value: Number(item.taxable_value), gst_rate: 5, cgst: Number(item.cgst), sgst: Number(item.sgst), igst: 0, line_total: 500 }],
          exchange_replacement: { variant_id: other.id, qty: 1, payment_mode: "cash" },
        });
        expect(exchange.exchangeInvoiceId).toBeTruthy();
        expect(await used(), "the replacement bill is counted").toBe(start + 4);
        expect(await billing.saveBillAction(await one_()), "the exchange did not open the door").toMatchObject(refused);

        // A bill already given to a customer while offline is accepted and counted.
        const sync = await import("@/app/api/sync/route");
        const device = await (await call(sync.POST, request("/api/sync", { method: "POST", body: { action: "register_device", branch_id: state.branch, label: "Cap" } }))).json();
        const offline = await one_();
        const sent = await call(sync.POST, request("/api/sync", { method: "POST", body: { entries: [{
          idempotency_key: offline.idempotency_key, op: "create_invoice", user_id: state.owner, branch_id: state.branch,
          device_id: device.device_id, device_seq: device.next_seq, created_at: new Date().toISOString(), payload: offline }] } }));
        expect((await sent.json()).results).toMatchObject([{ ok: true }]);
        expect(await used()).toBe(start + 5);

        const { loadBillUsage } = await import("@/lib/billing/bill-usage");
        const { billLimitNotice } = await import("@/lib/billing/bill-limit");
        const { withTenantTx } = await import("@/lib/db");
        process.env.DEPLOYMENT_TARGET = "cloudflare";
        try {
          const usage = await withTenantTx({ tenantId: state.tenant, isPlatformAdmin: false }, (c) => loadBillUsage(c, state.tenant));
          expect(usage).toEqual({ used: start + 5, limit: start + 3 });
          expect(billLimitNotice(usage)).toMatchObject({ full: true });
        } finally {
          process.env.DEPLOYMENT_TARGET = "desktop";
        }

        // The Super Admin raises the limit and billing carries on.
        await shopSet("max_bills_per_year = $2", start + 7);
        expect(await billing.saveBillAction(await one_())).toMatchObject({ ok: true });
        await shopSet("app_channel = 'desktop', max_bills_per_year = 0");
        expect(await billing.saveBillAction(await one_()), "never in the Windows app").toMatchObject({ ok: true });
      } finally {
        await shopSet("app_channel = 'desktop', max_bills_per_year = NULL");
      }
    }, 60_000);
  });

  describe("an extra copy of every backup in a folder the shop picks", () => {
    it("copies each backup there, notes a missing drive, and refuses its own data folder", async () => {
      const fs = await import("fs");
      const os = await import("os");
      const path = await import("path");
      const { POST, GET } = await import("@/app/api/desktop/backup/route");
      const post = async (body: unknown) => {
        const res = await call(POST as any, request("/api/desktop/backup", { method: "POST", body }));
        return { status: res.status, ...(await res.json()) };
      };
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-usb-"));
      const copiesIn = () =>
        fs.existsSync(path.join(folder, "Nexus ERP backups"))
          ? fs.readdirSync(path.join(folder, "Nexus ERP backups")).filter((f) => f.endsWith(".nexusbackup"))
          : [];

      const { getDesktopDataDir } = await import("@/lib/storage/local-storage");
      expect((await post({ action: "set_copy_folder", folder: getDesktopDataDir() })).status, "not its own folder").toBe(400);
      expect((await post({ action: "set_copy_folder", folder: path.join(folder, "missing") })).status).toBe(400);

      const set = await post({ action: "set_copy_folder", folder });
      expect(set, JSON.stringify(set)).toMatchObject({ ok: true, copies: { folder } });
      const saved = await post({ action: "backup_local" });
      expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, copy: { copied: true } });
      expect(copiesIn()).toContain(saved.filename);
      const listed = await (await call(GET as any, request("/api/desktop/backup"))).json();
      expect(listed.copies).toMatchObject({ folder, lastCopyFile: saved.filename, lastError: null });

      // The drive is unplugged: the backup is still made on the PC and the failure is noted.
      fs.rmSync(folder, { recursive: true, force: true });
      const unplugged = await post({ action: "backup_local" });
      expect(unplugged, JSON.stringify(unplugged)).toMatchObject({ ok: true, copy: { copied: false } });
      const after = await (await call(GET as any, request("/api/desktop/backup"))).json();
      expect(after.copies.lastError).toMatch(/not there/);

      expect(await post({ action: "set_copy_folder", folder: null })).toMatchObject({ ok: true, copies: { folder: null } });
      expect((await post({ action: "backup_local" })).copy).toEqual({ copied: false, error: null });
    }, 120_000);
  });

  describe("lenient products and quick restock", () => {
    it("makes a code when none is typed, keeps it on edit, and restocks every size at once", async () => {
      await applyLicence();
      const inv = await import("@/actions/inventory");
      const base = {
        category: "Sandals", uom: "PAIR", hsnCode: "6403", gstRate: 5, customFields: {},
        costPrice: 100, mrp: 300, sellingPrice: 250, wholesalePrice: 200, lowStockThreshold: 2,
      };
      const first = await inv.createProductWithVariantsAction({ ...base, modelCode: "", name: "Green Sandal", combinations: [{ size: "6" }, { size: "7" }] });
      const second = await inv.createProductWithVariantsAction({ ...base, modelCode: "  ", name: "Grey Slider", combinations: [{}] });
      expect(first, JSON.stringify(first)).toMatchObject({ ok: true });
      expect(second, JSON.stringify(second)).toMatchObject({ ok: true });
      const code = async (id: string) => (await one("SELECT model_code FROM products WHERE id = $1", [id])).model_code as string;
      const c1 = await code((first as any).productId);
      const c2 = await code((second as any).productId);
      expect(c1).toMatch(/^GS-\d{4}$/);
      expect(c2).toMatch(/^GS-\d{4}$/);
      expect(c2, "the next free number").not.toBe(c1);
      expect(await inv.createProductWithVariantsAction({ ...base, modelCode: "", name: "", combinations: [{}] })).toMatchObject({ ok: false });

      const edit = await inv.updateProductAction({ productId: (first as any).productId, modelCode: "", name: "Green Sandal Plus", uom: "PAIR", gstRate: 5 });
      expect(edit, JSON.stringify(edit)).toMatchObject({ ok: true });
      expect(await code((first as any).productId), "a blank code on edit keeps the old one").toBe(c1);

      const sizes = (first as any).variants.map((v: any) => v.variant_id) as string[];
      const before = await Promise.all(sizes.map((v) => stock(v)));
      const done = await inv.restockAction({ branchId: state.branch, lines: [{ variantId: sizes[0], qty: 12 }, { variantId: sizes[1], qty: 2.5 }, { variantId: sizes[1], qty: 0 }] });
      expect(done, JSON.stringify(done)).toMatchObject({ ok: true, added: 14.5 });
      expect(await stock(sizes[0])).toBe(before[0] + 12);
      expect(await stock(sizes[1])).toBe(before[1] + 2.5);
      expect(await inv.restockAction({ branchId: state.branch, lines: [{ variantId: sizes[0], qty: 0 }] })).toMatchObject({ ok: false });
    });

    it("saves the IMEI, batch and expiry typed on a bill line and prints them", async () => {
      const billing = await import("@/actions/billing");
      const payload = await bill([{ v: state.v7, qty: 1 }]);
      (payload.items as any[])[0].product_name += " — IMEI/S.No: 356789012345678, Batch B24, Exp 2027-03";
      const saved = await billing.saveBillAction(payload);
      expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
      const preview = await billing.getInvoicePreviewAction((saved as any).id);
      expect(JSON.stringify(preview)).toContain("IMEI/S.No: 356789012345678, Batch B24, Exp 2027-03");
    });
  });

  describe("profit on the Stock Value page", () => {
    it("shows sales with GST but works out profit without it", async () => {
      const { loadPeriodProfitSummary } = await import("@/lib/analytics/stock-valuation");
      const { withTenantTx } = await import("@/lib/db");
      const branches = (await all("SELECT id FROM branches WHERE tenant_id = $1", [state.tenant])).map((b) => b.id);
      const summary = await withTenantTx({ tenantId: state.tenant, isPlatformAdmin: false }, (c) =>
        loadPeriodProfitSummary(c, state.tenant, branches)
      );
      const gst = await num(
        `SELECT COALESCE(SUM(CASE WHEN i.invoice_type = 'return_credit_note' THEN -1 ELSE 1 END * (ii.cgst + ii.sgst + ii.igst)), 0)
         FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
         WHERE i.tenant_id = $1 AND i.status NOT IN ('draft', 'cancelled') AND i.invoice_type IN ('sale', 'return_credit_note')`,
        [state.tenant]
      );
      const all_ = summary["All Time"];
      expect(gst, "the test shop has GST bills").toBeGreaterThan(0);
      // Bills round their totals, so a few paise may differ.
      expect(all_.revenue - all_.cost - all_.profit, "GST is not profit").toBeCloseTo(gst, 0);
    });
  });
});
