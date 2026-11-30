/**
 * The web app signed in to the database as the restricted role nexus_app, so row
 * level security keeps one business away from another. Main flows run through the
 * real screens' actions and routes against a throwaway database.
 *
 *   npm run test:app-role
 *
 * The database is owned by a role like Neon's owner (no superuser, bypasses row
 * level security), which runs the migrations. Only the app signs in as nexus_app.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { NextRequest } from "next/server";
import { Pool, type PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const jar = new Map<string, string>();
/** The page the browser is on: it decides which of the two sign-ins an action uses. */
const browser = vi.hoisted(() => ({ at: "/dashboard" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    has: (name: string) => jar.has(name),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => jar.set(name, value),
    delete: (name: string) => jar.delete(name),
  }),
  headers: async () => new Headers({ host: "127.0.0.1:3000", referer: `http://127.0.0.1:3000${browser.at}` }),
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

// File storage held in memory.
const files = new Map<string, { bytes: number; type: string }>();
vi.mock("@/lib/storage/s3-client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/storage/s3-client")>();
  return {
    ...real,
    getPublicAssetUrl: () => null,
    getPresignedUploadUrl: async (o: { kind: string; key: string; contentLength: number; contentType: string }) => {
      files.set(`${o.kind}:${o.key}`, { bytes: o.contentLength, type: o.contentType });
      return "http://127.0.0.1:1/upload";
    },
    getPresignedDownloadUrl: async () => "http://127.0.0.1:1/download",
    headObject: async (kind: string, key: string) => {
      const file = files.get(`${kind}:${key}`);
      return { exists: Boolean(file), contentLength: file?.bytes ?? 0, contentType: file?.type };
    },
    uploadBuffer: async (kind: string, key: string, body: Uint8Array, type: string) => {
      files.set(`${kind}:${key}`, { bytes: body.length, type });
    },
    readObject: async () => null,
    deleteObject: async (kind: string, key: string) => void files.delete(`${kind}:${key}`),
    listObjectsByPrefix: async () => [],
  };
});

const enabled = Boolean(process.env.NEXUS_WINDOWS_TEST);
const ROOT = path.resolve(__dirname, "../..");
const BASE = "http://127.0.0.1:3000";
const CRON_SECRET = "cron-secret-for-this-test-only";
const SETUP_TOKEN = "setup-token-for-this-test-only";
const PASSWORD = "Test#Pass-123";

/** The test's own look at the data; it sees everything. */
let db: Pool;
/** Every refusal the database gave the app, including ones the app swallowed. */
const refused: string[] = [];
const state: Record<string, any> = {};
const jars: Record<string, Map<string, string>> = {};

const all = async <T = any>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.query(sql, params)).rows as T[];
const one = async <T = any>(sql: string, params: unknown[] = []): Promise<T> => (await all<T>(sql, params))[0];
const num = async (sql: string, params: unknown[] = []) => Number(Object.values((await one(sql, params)) ?? { n: 0 })[0] ?? 0);
const stock = (variantId: string, branchId: string = state.branch) =>
  num("SELECT COALESCE(SUM(quantity),0) FROM branch_stock WHERE variant_id = $1 AND branch_id = $2", [variantId, branchId]);

/** Records permission and row level security refusals on every connection the app opens. */
function watch(pool: Pool) {
  pool.on("connect", (client: PoolClient) => {
    const send = client.query.bind(client) as (...a: unknown[]) => any;
    (client as unknown as { query: unknown }).query = (...args: unknown[]) => {
      const result = send(...args);
      result?.catch?.((err: { code?: string; message: string }) => {
        if (err.code === "42501") refused.push(`${err.message} :: ${String(args[0]).replace(/\s+/g, " ").slice(0, 160)}`);
      });
      return result;
    };
  });
}

beforeAll(async () => {
  if (!enabled) return;
  const server = new URL(process.env.DATABASE_URL!);
  if (!["127.0.0.1", "localhost"].includes(server.hostname)) throw new Error("This test only runs on a throwaway local database.");
  const urlFor = (user: string) => {
    const url = new URL(server);
    url.username = user;
    url.password = "";
    url.pathname = "/app_role";
    return url.toString();
  };

  const admin = new Pool({ connectionString: server.toString() });
  await admin.query("CREATE ROLE app_role_owner LOGIN NOSUPERUSER CREATEDB CREATEROLE BYPASSRLS");
  await admin.query("CREATE DATABASE app_role OWNER app_role_owner");
  await admin.end();
  const { runDesktopMigrations } = await import("@/lib/db/desktop-migrate");
  await runDesktopMigrations(urlFor("app_role_owner"), path.join(ROOT, "db/migrations"));

  const superuser = new URL(server);
  superuser.pathname = "/app_role";
  db = new Pool({ connectionString: superuser.toString() });

  Object.assign(process.env, {
    DATABASE_URL: urlFor("nexus_app"),
    DEPLOYMENT_TARGET: "cloudflare",
    CRON_SECRET,
    APP_OWNER_BOOTSTRAP_TOKEN: SETUP_TOKEN,
    NEXUS_LICENSE_PRIVATE_KEY: process.env.NEXUS_TEST_PRIVATE_KEY,
    S3_ENDPOINT: "http://127.0.0.1:1",
    S3_ACCESS_KEY_ID: "test",
    S3_SECRET_ACCESS_KEY: "test",
  });
  const appPool = new Pool({ connectionString: process.env.DATABASE_URL });
  watch(appPool);
  globalThis.__nexusPgPool = appPool;
}, 120_000);

afterEach(() => {
  expect(refused.splice(0), "the database refused the app").toEqual([]);
});

afterAll(async () => {
  if (!enabled) return;
  await db.end();
  await globalThis.__nexusPgPool?.end();
});

// ───────────────────────────── requests and sessions ─────────────────────────────

function request(url: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { host: "127.0.0.1:3000", origin: BASE, "content-type": "application/json", ...init.headers };
  if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  return new NextRequest(`${BASE}${url}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}
const params = <T>(value: T) => ({ params: Promise.resolve(value) });

/** Runs a route and keeps any cookie it sets, like a browser. */
async function call(handler: any, req: NextRequest, context?: unknown): Promise<Response> {
  const res: Response = await handler(req, context);
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const at = pair.indexOf("=");
    const [name, value] = [pair.slice(0, at), pair.slice(at + 1)];
    if (!value || /max-age=0|expires=thu, 01 jan 1970/i.test(line)) jar.delete(name);
    else jar.set(name, value);
  }
  return res;
}

/** The body is part of the message, so a failure says why. */
async function ok(res: Response, label = "request") {
  if (res.status >= 300) throw new Error(`${label}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res;
}

function become(who: string) {
  jar.clear();
  jars[who]?.forEach((v, k) => jar.set(k, v));
  browser.at = who === "admin" ? "/platform" : "/dashboard";
}

async function signIn(who: string, identifier: string, password = PASSWORD) {
  const auth = await import("@/app/api/auth/route");
  delete jars[who];
  become(who);
  const res = await ok(await call(auth.POST, request("/api/auth", { method: "POST", body: { identifier, password } })), `sign in ${identifier}`);
  jars[who] = new Map(jar);
  return res.json();
}

/** Opens a page the way the server does and returns everything it passed to the screen. */
async function open(load: Promise<{ default: any }>, props: Record<string, unknown> = {}, search: Record<string, string> = {}) {
  const { default: Page } = await load;
  const tree = await Page({ params: Promise.resolve(props), searchParams: Promise.resolve(search), children: null });
  const seen = new WeakSet<object>();
  return JSON.stringify(tree, (key, value) => {
    if (key.startsWith("_")) return undefined;
    if (value && typeof value === "object") {
      if (seen.has(value)) return undefined;
      seen.add(value);
    }
    return value;
  });
}

/** Builds a bill the way the billing screen does. */
async function bill(lines: Array<{ v: any; qty: number }>, extra: Record<string, unknown> = {}, paid?: number) {
  const { calculateInvoiceGst } = await import("@/lib/gst/calculator");
  const calc = calculateInvoiceGst({
    invoice_type: "sale",
    tax_mode: "inclusive",
    branch_state_code: "27",
    place_of_supply_state_code: "27",
    bill_discount_type: null,
    bill_discount_value: 0,
    items: lines.map((l) => ({
      variant_id: l.v.id,
      product_name: l.v.name,
      sku: l.v.sku,
      hsn_code: "6403",
      qty: l.qty,
      unit_price: 500,
      fallback_gst_rate: 5,
    })),
  });
  const received = paid ?? calc.grand_total;
  return {
    idempotency_key: crypto.randomUUID(),
    draft_id: null as string | null,
    is_draft: false,
    branch_id: state.branch,
    invoice_type: "sale" as const,
    customer_id: null as string | null,
    customer_snapshot: { name: "Walk-In Customer", state_code: "27" },
    tax_mode: "inclusive" as const,
    supply_type: calc.supply_type,
    subtotal: calc.subtotal,
    discount_type: null,
    discount_value: 0,
    discount_amount: calc.discount_amount,
    taxable_amount: calc.taxable_amount,
    cgst_amount: calc.cgst_amount,
    sgst_amount: calc.sgst_amount,
    igst_amount: calc.igst_amount,
    round_off: calc.round_off,
    grand_total: calc.grand_total,
    paid_amount: received,
    credit_redeemed: 0,
    items: calc.items,
    payments: received > 0 ? [{ mode: "cash" as const, amount: received }] : [],
    ...extra,
  };
}
const toCustomer = () => ({ customer_id: state.customer, customer_snapshot: { name: "Asha Traders", state_code: "27" } });
const trashId = async (entityId: string) => (await one("SELECT id FROM trash_items WHERE entity_id::text = $1", [entityId])).id as string;

// ───────────────────────────── what the code asks for, against what the role has ─────────────────────────────

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return /^(__tests__|__integration__|dev)$/.test(entry.name) ? [] : sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

describe.skipIf(!enabled).sequential("web app signed in as nexus_app", () => {
  describe("the role", () => {
    it("is what the app is signed in as, and cannot step around row level security", async () => {
      const { query } = await import("@/lib/db");
      const res = await query("SELECT rolname, rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname = current_user");
      expect(res.rows).toEqual([{ rolname: "nexus_app", rolsuper: false, rolbypassrls: false, rolcreaterole: false }]);
      expect(await num("SELECT COUNT(*) FROM pg_auth_members WHERE member = 'nexus_app'::regrole"), "member of no other role").toBe(0);
      expect(await num("SELECT COUNT(*) FROM pg_class WHERE relowner = 'nexus_app'::regrole"), "owns nothing").toBe(0);
    });

    it("may do everything the code asks of a table or database function", async () => {
      const tables = (await all("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).map((r) => r.tablename as string);
      const functions = (
        await all("SELECT DISTINCT p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace")
      ).map((r) => r.proname as string);
      const needs = new Map<string, string>();
      const callsFunction = new Map<string, string>();
      for (const file of sourceFiles(path.join(ROOT, "src"))) {
        const text = fs.readFileSync(file, "utf8");
        const where = path.relative(ROOT, file);
        for (const table of tables) {
          const used = (verb: string) => new RegExp(`\\b${verb}\\s+(public\\.)?${table}\\b`).test(text);
          if (used("INSERT\\s+INTO")) needs.set(`${table} INSERT`, where);
          if (used("DELETE\\s+FROM")) needs.set(`${table} DELETE`, where);
          if (used("UPDATE")) needs.set(`${table} UPDATE`, where);
          if (used("FROM") || used("JOIN")) needs.set(`${table} SELECT`, where);
        }
        for (const match of text.matchAll(/\bpublic\.([a-z_0-9]+)\(/g)) {
          if (functions.includes(match[1])) callsFunction.set(match[1], where);
        }
      }
      expect(needs.size, "the scan found the app's statements").toBeGreaterThan(80);
      const missing: string[] = [];
      for (const [need, where] of needs) {
        const [table, privilege] = need.split(" ");
        const row = await one("SELECT has_table_privilege('nexus_app', $1, $2) AS ok", [`public.${table}`, privilege]);
        if (!row.ok) missing.push(`${need} (${where})`);
      }
      for (const [name, where] of callsFunction) {
        const row = await one(
          "SELECT bool_and(has_function_privilege('nexus_app', oid, 'EXECUTE')) AS ok FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = $1",
          [name]
        );
        if (!row.ok) missing.push(`EXECUTE ${name} (${where})`);
      }
      expect(missing).toEqual([]);
    });

    it("sees every table that holds a business's rows only through row level security", async () => {
      const open = await all(
        `SELECT c.relname FROM pg_class c
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
         WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
           AND NOT (c.relrowsecurity AND c.relforcerowsecurity
                    AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid))`
      );
      expect(open).toEqual([]);
      // Policies go through the two helper functions, so a mistyped setting name cannot slip in.
      expect(
        await all(
          "SELECT tablename, policyname FROM pg_policies WHERE coalesce(qual, '') || coalesce(with_check, '') LIKE '%current_setting%'"
        )
      ).toEqual([]);
    });
  });

  describe("signing up and signing in", () => {
    it("sets up the Super Admin once", async () => {
      const platform = await import("@/app/api/platform/route");
      const body = { token: SETUP_TOKEN, fullName: "Super Admin", email: "admin@nexus.test", password: PASSWORD };
      await ok(await call(platform.POST, request("/api/platform", { method: "POST", body })), "setup");
      expect((await call(platform.POST, request("/api/platform", { method: "POST", body }))).status).toBe(400);
      expect(await signIn("admin", "admin@nexus.test")).toMatchObject({ redirectTo: "/platform" });
    });

    it("keeps a new business waiting until approval, then lets it in", async () => {
      const signup = await import("@/app/api/auth/signup/route");
      const { LEGAL_VERSION } = await import("@/lib/legal/operator");
      jar.clear();
      const res = await ok(
        await call(
          signup.POST,
          request("/api/auth/signup", {
            method: "POST",
            body: {
              businessName: "Alpha Footwear", verticalKey: "footwear", fullName: "Alpha Owner", email: "alpha@shop.test",
              password: PASSWORD, phone: "9000000001", address: "Alpha Street", acceptedTerms: LEGAL_VERSION,
            },
          })
        ),
        "signup"
      );
      expect(await res.json()).toMatchObject({ kycPending: true });
      state.tenant = (await one("SELECT id FROM tenants WHERE name = 'Alpha Footwear'")).id;
      state.slug = (await one("SELECT slug FROM tenants WHERE id = $1", [state.tenant])).slug;
      state.branch = (await one("SELECT id FROM branches WHERE tenant_id = $1", [state.tenant])).id;

      expect(await signIn("owner", "alpha@shop.test")).toMatchObject({ redirectTo: "/kyc-pending", kycStatus: "pending" });
      const { reviewTenantKycAction } = await import("@/actions/platform");
      become("admin");
      await reviewTenantKycAction({ tenantId: state.tenant, decision: "rejected", rejectionReason: "Add the address" });
      expect(await signIn("owner", "alpha@shop.test")).toMatchObject({ redirectTo: "/kyc-pending", kycStatus: "rejected" });
      const kyc = await import("@/app/api/auth/kyc/route");
      expect(await (await ok(await kyc.GET(), "kyc status")).json()).toMatchObject({ rejectionReason: "Add the address" });
      await ok(await call(kyc.PATCH, request("/api/auth/kyc", { method: "PATCH", body: { phone: "9000000001", address: "1 Alpha Street" } })), "resubmit");
      await open(import("@/app/kyc-pending/page"));

      become("admin");
      await reviewTenantKycAction({ tenantId: state.tenant, decision: "approved", tier: "tier_4" });
      expect(await signIn("owner", "alpha@shop.test")).toMatchObject({ redirectTo: "/dashboard", kycStatus: "approved" });
      const { acceptTermsAction } = await import("@/actions/legal");
      expect(await acceptTermsAction()).toEqual({ ok: true });
    });

    it("refuses a wrong password, takes a reset request and changes a password", async () => {
      const auth = await import("@/app/api/auth/route");
      jar.clear();
      const bad = await call(auth.POST, request("/api/auth", { method: "POST", body: { identifier: "alpha@shop.test", password: "wrong-password" } }));
      expect(bad.status).toBe(401);
      await ok(await call(auth.PATCH, request("/api/auth", { method: "PATCH", body: { action: "request_reset", identifier: "alpha@shop.test" } })), "reset request");
      expect(await num("SELECT COUNT(*) FROM password_reset_requests WHERE tenant_id = $1", [state.tenant])).toBe(1);
      become("owner");
      await ok(
        await call(auth.PATCH, request("/api/auth", { method: "PATCH", body: { action: "change_password", currentPassword: PASSWORD, newPassword: `${PASSWORD}x` } })),
        "change password"
      );
      await signIn("owner", "alpha@shop.test", `${PASSWORD}x`);
    });
  });

  describe("the Super Admin console", () => {
    it("adds a second business and changes its plan, limits and access", async () => {
      const control = await import("@/actions/customer-control");
      const platform = await import("@/actions/platform");
      become("admin");
      const made = await control.createCustomerAction({
        appChannel: "web", businessName: "Beta Mart", ownerName: "Beta Owner", email: "beta@shop.test", phone: "9000000002",
        tier: "tier_2", yearlyPrice: 5000, dueDate: "2030-01-01", verticalKey: "fmcg", stateCode: "33", gstin: "", customDomain: "", password: PASSWORD,
      });
      expect(made).toMatchObject({ ok: true });
      const other = (state.other = (made as any).tenantId as string);
      const owner = (await one("SELECT id FROM profiles WHERE tenant_id = $1", [other])).id;
      await platform.updateTenantTierAction(other, "tier_4");
      await platform.setFeatureOverrideAction(other, "trash_bin", "enable");
      await platform.applyFeatureOverridesBatchAction(other, { trash_bin: true }, "test");
      await platform.updateTenantQuotasAndStatusAction(other, { status: "active", maxUsers: 10, maxBranches: 5, maxStorageMb: 100, customDomain: null });
      await platform.adminSetUserPasswordAction(owner, PASSWORD, false);
      await platform.updatePermissionMatrixAction(other, "worker", "billing.cancel", false);
      await platform.upsertMasterHsnAction({ code: "9999", description: "Test goods", category: "General", rateRuleType: "flat", defaultGstRate: 5 });
      await platform.updatePlatformSupportConfigAction({ support_name: "Help Desk", support_phone: "9000000003" });
      for (const result of [
        await control.blockCustomerAction({ tenantId: other, blocked: true, message: "Payment due" }),
        await control.blockCustomerAction({ tenantId: other, blocked: false }),
        await control.setCustomerPlanAction(other, "tier_4"),
        await control.saveRenewalAction({ tenantId: other, dueDate: "2031-01-01", yearlyPrice: 6000 }),
        await control.grantExtraDaysAction(other, 3),
        await control.setCustomerPasswordAction(other, owner, PASSWORD, false),
        await control.setUserBlockAction(other, owner, true),
        await control.setUserBlockAction(other, owner, false),
        await control.setUserTierAction(other, owner, "tier_4"),
        await control.setBillLimitAction(other, 500),
        await control.setAppChannelAction(other, "desktop"),
        await control.allowNewPcAction(other),
        await control.createActivationKeyAction(other, "NX-ABCDEF-123456"),
        await control.setAppChannelAction(other, "web"),
      ]) {
        expect(result).toMatchObject({ ok: true });
      }
    });

    it("records renewal payments, which no shop can read", async () => {
      const platform = await import("@/actions/platform");
      const control = await import("@/actions/customer-control");
      become("admin");
      await platform.recordTenantPaymentAction({ tenantId: state.other, amount: 6000, paymentMode: "upi", nextDueDate: "2032-01-01" });
      expect(await control.recordCustomerPaymentAction({ tenantId: state.tenant, amount: 4000, paymentMode: "cash" })).toMatchObject({ ok: true });
      await platform.markTenantUnpaidAction(state.tenant);
      expect(await num("SELECT COUNT(*) FROM tenant_renewal_payments")).toBe(2);
      const page = await open(import("@/app/platform/(console)/tenants/page"));
      expect(page).toContain('"total_collected":6000');
      expect(await open(import("@/app/platform/(console)/tenants/[id]/page"), { id: state.other })).toContain("6000");
    });

    it("manages branches and people, and archives and restores them", async () => {
      const org = await import("@/actions/platform-org");
      const platform = await import("@/actions/platform");
      become("admin");
      const other = state.other as string;
      await org.platformCreateBranchAction({ tenantId: other, name: "Beta Two", code: "BTW", type: "retail", stateCode: "33" });
      const branch = (await one("SELECT id FROM branches WHERE tenant_id = $1 AND code = 'BTW'", [other])).id;
      await org.platformUpdateBranchAction({ id: branch, name: "Beta Second", code: "BTW", type: "retail", stateCode: "33" });
      await org.platformCreatePersonAction({ tenantId: other, fullName: "Beta Staff", username: "betastaff", role: "worker", password: PASSWORD, branchId: branch });
      const staff = (await one("SELECT id FROM profiles WHERE username = 'betastaff'")).id;
      await org.platformUpdatePersonAction({ tenantId: other, userId: staff, fullName: "Beta Staff One", role: "worker", branchIds: [branch] });
      await org.platformTogglePersonActiveAction(staff, false);
      await org.platformTogglePersonActiveAction(staff, true);
      await org.platformResetPersonPasswordAction(staff, PASSWORD);
      await org.setPersonTierAction(staff, "tier_1");
      await platform.deleteTenantUserAction(staff, "betastaff");
      await platform.restoreTenantUserAction(staff);
      await org.platformDeleteBranchAction(branch);
      const slug = (await one("SELECT slug FROM tenants WHERE id = $1", [other])).slug;
      await platform.deleteTenantWorkspaceAction(other, slug);
      await platform.restoreTenantWorkspaceAction(other);
      expect(await num("SELECT COUNT(*) FROM tenants WHERE id = $1 AND deleted_at IS NULL", [other])).toBe(1);
    });

    it("opens every console page and the full export", async () => {
      become("admin");
      await open(import("@/app/platform/(console)/layout"));
      expect(await open(import("@/app/platform/(console)/page"))).toBeTruthy();
      await expect(open(import("@/app/platform/(console)/access/page"))).rejects.toThrow("REDIRECT");
      await expect(open(import("@/app/platform/(console)/permissions/page"))).rejects.toThrow("REDIRECT");
      for (const load of [
        () => import("@/app/platform/(console)/enquiries/page"),
        () => import("@/app/platform/(console)/infrastructure/page"),
        () => import("@/app/platform/(console)/organisation/page"),
        () => import("@/app/platform/(console)/settings/page"),
      ]) {
        await open(load());
      }
      const exported = await import("@/app/api/platform/export/route");
      await ok(await call(exported.GET, request(`/api/platform/export?tenant=${state.tenant}`)), "platform export");
      const platform = await import("@/app/api/platform/route");
      const dump = await (await ok(await call(platform.GET, request("/api/platform", { headers: { "x-nexus-scope": "platform" } })), "migration export")).json();
      expect(dump.database.tenants).toHaveLength(2);
    });
  });

  describe("a shop's settings, staff and catalogue", () => {
    it("saves settings, branches and staff", async () => {
      const s = await import("@/actions/settings");
      become("owner");
      await s.updateBusinessBillingProfileAction({ gstin: "27ABCDE1234F1Z5", address: "1 Alpha Street" } as any);
      await s.updateTaxConfigAction({ default_tax_mode: "inclusive", allow_negative_stock: false } as any);
      await s.updateBrandConfigAction({ primary_color: "#0284c7" } as any);
      await s.updateLedgerConfigAction({ item_columns: [{ key: "lr_no", label: "LR No", type: "text" }], header_fields: [] } as any);
      await s.updateCategoryTemplatesAction([]);
      await s.upsertVariantAxisAction({ name: "Width", presetValues: ["Wide"] });
      await s.createCustomFieldAction({ fieldKey: "season", label: "Season", fieldType: "text", options: [], showOnBill: false, showOnWebsite: false, showInCatalogue: true });
      const field = (await one("SELECT id FROM custom_field_definitions WHERE tenant_id = $1 AND field_key = 'season'", [state.tenant])).id;
      await s.updateCustomFieldAction({ id: field, label: "Season", fieldType: "text", options: [], showOnBill: true, showOnWebsite: false, showInCatalogue: true });
      await s.deleteCustomFieldAction(field);
      await s.deleteVariantAxisAction((await one("SELECT id FROM variant_axis_definitions WHERE tenant_id = $1 AND name = 'Width'", [state.tenant])).id);

      await s.createBranchAction({ name: "Second Shop", code: "SEC", type: "retail", stateCode: "27" });
      await s.createBranchAction({ name: "Temp Store", code: "TMP", type: "warehouse", stateCode: "27" });
      state.branch2 = (await one("SELECT id FROM branches WHERE tenant_id = $1 AND code = 'SEC'", [state.tenant])).id;
      await s.updateBranchAction({ id: state.branch2, name: "Second Shop", code: "SEC", type: "retail", stateCode: "27" });
      await s.deleteBranchAction((await one("SELECT id FROM branches WHERE tenant_id = $1 AND code = 'TMP'", [state.tenant])).id);
      await s.toggleDeviceActiveAction((await one("SELECT id FROM devices WHERE tenant_id = $1 LIMIT 1", [state.tenant])).id, true);

      await s.createStaffAction({ fullName: "Counter Staff", username: "counter1", role: "worker", password: PASSWORD, branchIds: [state.branch] });
      const staff = (await one("SELECT id FROM profiles WHERE username = 'counter1'")).id;
      await s.updateStaffAction({ id: staff, fullName: "Counter One", role: "worker" });
      await s.resetStaffPasswordAction(staff, PASSWORD);
      await s.toggleStaffActiveAction(staff, false);
      await s.toggleStaffActiveAction(staff, true);
      await s.updateTenantRolePermissionAction("worker", "billing.cancel", false);
      await s.updateMyProfileAction({ fullName: "Alpha Owner", email: "alpha@shop.test", phone: "9000000001" });
      await s.changeMyPasswordAction({ currentPassword: `${PASSWORD}x`, newPassword: PASSWORD });
      await signIn("owner", "alpha@shop.test");
      await signIn("staff", "counter1");
      const { getServerSessionContext } = await import("@/lib/auth/session");
      expect((await getServerSessionContext())?.tenant?.id).toBe(state.tenant);
      become("owner");
      const { setActiveBranchAction } = await import("@/actions/branch");
      await setActiveBranchAction(state.branch);
      jars.owner = new Map(jar);
    });

    it("adds suppliers, products, stock, imports and customers", async () => {
      const inv = await import("@/actions/inventory");
      become("owner");
      await inv.createSupplierAction({ name: "Agra Leather", phone: "9000000010", suppliedProducts: ["Leather"] });
      await inv.createSupplierAction({ name: "Unused Supplier" });
      state.supplier = (await one("SELECT id FROM suppliers WHERE name = 'Agra Leather'")).id;
      await inv.updateSupplierAction({ id: state.supplier, name: "Agra Leather", phone: "9000000011" });
      expect(await inv.deleteSupplierAction((await one("SELECT id FROM suppliers WHERE name = 'Unused Supplier'")).id)).toEqual({ ok: true });

      const made = await inv.createProductWithVariantsAction({
        modelCode: "SANDAL-1", name: "Leather Sandal", category: "Sandals", uom: "PAIR", hsnCode: "6403", gstRate: 5, customFields: {},
        costPrice: 200, mrp: 600, sellingPrice: 500, wholesalePrice: 400, lowStockThreshold: 3,
        combinations: [{ size: "7" }, { size: "8" }], supplierId: state.supplier, openingStock: { branchId: state.branch, quantity: 100 },
      });
      expect(made).toMatchObject({ ok: true });
      state.product = (made as any).productId;
      [state.v7, state.v8] = await all(
        "SELECT v.id, v.sku, p.name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.id = $1 ORDER BY v.sku",
        [state.product]
      );
      expect(await inv.updateProductAction({ productId: state.product, modelCode: "SANDAL-1", name: "Leather Sandal", uom: "PAIR", gstRate: 5, sellingPrice: 500 })).toEqual({ ok: true });
      await inv.adjustStockAction({ branchId: state.branch, variantId: state.v8.id, changeQty: 5, reason: "adjustment" });
      expect(await inv.restockAction({ branchId: state.branch, lines: [{ variantId: state.v8.id, qty: 5 }] })).toMatchObject({ ok: true });
      expect(await stock(state.v8.id)).toBe(110);
      await inv.deleteProductAction(state.product);
      await inv.restoreProductAction(state.product);

      const job = await inv.createImportJobAction(state.branch, 1);
      await inv.stageImportChunkAction(job, [
        { rowNo: 1, payload: { model_code: "BULK-1", name: "Bulk Shoe", sku: "BULK-1-8", size: "8", opening_qty: 12, cost_price: 100, selling_price: 300, mrp: 350, wholesale_price: 250, gst_rate: 5, hsn_code: "6403", uom: "PAIR", attributes: { size: "8" } } },
      ]);
      expect(await inv.commitImportJobAction(job)).toEqual({ ok: true, committed_rows: 1 });

      const base = { customerType: "wholesale" as const, defaultDiscountPct: 0, creditLimit: 100000, creditDays: 30, stateCode: "27" };
      await inv.createCustomerAction({ name: "Asha Traders", phone: "9000000099", ...base });
      await inv.createCustomerAction({ name: "Old Customer", ...base });
      state.customer = (await one("SELECT id FROM customers WHERE name = 'Asha Traders'")).id;
      await inv.updateCustomerAction({ id: state.customer, name: "Asha Traders", phone: "9000000099", ...base });
      await inv.deleteCustomerAction((await one("SELECT id FROM customers WHERE name = 'Old Customer'")).id);
    });

    it("uploads, saves and removes a product photo", async () => {
      const presign = await import("@/app/api/storage/presign/route");
      const storefront = await import("@/actions/storefront");
      become("owner");
      const ask = async (purpose: string) =>
        (await (await ok(await call(presign.POST, request("/api/storage/presign", { method: "POST", body: { purpose, hash: "photo0001", contentLength: 2048, contentType: "image/jpeg" } })), purpose)).json()).key as string;
      const key = await ask("product_full");
      await ask("product_thumb");
      await storefront.confirmProductImageAction(state.product, key, true);
      expect(await num("SELECT storage_used_bytes FROM tenants WHERE id = $1", [state.tenant])).toBe(4096);
      await storefront.listPhotosToPrepareAction();
      await storefront.removeProductImageAction(state.product, key);
      expect(await num("SELECT storage_used_bytes FROM tenants WHERE id = $1", [state.tenant])).toBe(0);
    });
  });

  describe("sales bills", () => {
    it("creates cash, credit and held bills", async () => {
      const billing = await import("@/actions/billing");
      become("owner");
      const payload = await bill([{ v: state.v7, qty: 2 }]);
      state.cashBill = await billing.createOrFinalizeInvoiceAction(payload);
      expect(await billing.createOrFinalizeInvoiceAction(payload)).toBe(state.cashBill);
      state.creditBill = await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v7, qty: 2 }], toCustomer(), 400));
      const held = await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v8, qty: 1 }], { is_draft: true }, 0));
      await billing.deleteDraftInvoiceAction(held);
      const kept = await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v8, qty: 1 }], { is_draft: true }, 0));
      expect(await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v8, qty: 1 }], { draft_id: kept }))).toBe(kept);
      expect((await billing.getInvoicePreviewAction(state.cashBill)).ok).toBe(true);
      expect((await billing.searchCustomersForBillingAction("Asha", "due")).total).toBe(1);
      await billing.collectCustomerDueAction({ customerId: state.customer, invoiceId: state.creditBill, amount: 100, mode: "upi" });
      expect(await num("SELECT current_due FROM customers WHERE id = $1", [state.customer])).toBe(500);
    });

    it("edits a bill many times, trims old versions and reverts", async () => {
      const r = await import("@/actions/bill-revisions");
      become("owner");
      await db.query("UPDATE tenants SET max_revisions_per_bill = 5 WHERE id = $1", [state.tenant]);
      for (const qty of [3, 4, 3, 4, 3, 4, 5]) {
        await r.updateFinalizedInvoiceAction(state.cashBill, await bill([{ v: state.v7, qty }]));
      }
      expect(await num("SELECT COUNT(*) FROM bill_revisions WHERE entity_id = $1", [state.cashBill])).toBe(5);
      const history: any = await r.getRevisionHistoryAction("invoice", state.cashBill);
      const list: any[] = Array.isArray(history) ? history : history.revisions;
      await r.revertInvoiceToVersionAction(state.cashBill, list[0].id);
      expect(await num("SELECT grand_total FROM invoices WHERE id = $1", [state.cashBill])).toBe(2000);
      expect((await r.getRecentActivityHistoryAction("invoice")).length).toBeGreaterThan(0);
    });

    it("voids a bill, then deletes, restores and purges it", async () => {
      const billing = await import("@/actions/billing");
      const r = await import("@/actions/bill-revisions");
      const trash = await import("@/actions/trash");
      become("owner");
      const before = await stock(state.v7.id);
      const id = await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v7, qty: 1 }], toCustomer(), 0));
      await billing.cancelInvoiceAction(id, "wrong bill");
      expect((await one("SELECT status FROM invoices WHERE id = $1", [id])).status).toBe("cancelled");
      expect(await stock(state.v7.id)).toBe(before);
      await r.deleteInvoiceAction(id, "test");
      expect(await num("SELECT COUNT(*) FROM invoices WHERE id = $1", [id])).toBe(0);
      expect(await open(import("@/app/dashboard/trash/page"))).toContain(id);
      await trash.restoreTrashItemAction(await trashId(id));
      expect(await num("SELECT COUNT(*) FROM invoices WHERE id = $1", [id])).toBe(1);
      await r.deleteInvoiceAction(id, "test");
      await trash.permanentlyDeleteTrashItemAction(await trashId(id));
      expect(await num("SELECT COUNT(*) FROM trash_items WHERE entity_id = $1", [id])).toBe(0);

      const due = await num("SELECT current_due FROM customers WHERE id = $1", [state.customer]);
      await r.deleteInvoiceAction(state.creditBill, "test");
      await trash.restoreTrashItemAction(await trashId(state.creditBill));
      expect(await num("SELECT current_due FROM customers WHERE id = $1", [state.customer])).toBe(due);

      await r.deleteInvoiceAction(await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v7, qty: 1 }])));
      await trash.emptyTrashAction();
      expect(await num("SELECT COUNT(*) FROM trash_items WHERE tenant_id = $1", [state.tenant])).toBe(0);
    });

    it("takes a return and an exchange, and shares a bill", async () => {
      const billing = await import("@/actions/billing");
      become("owner");
      const sold = (state.returnedBill = await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v7, qty: 3 }])));
      const line = (await billing.getInvoiceItemsForReturnAction(sold)).items[0];
      const back = () => ({
        idempotency_key: crypto.randomUUID(), parent_invoice_id: sold, subtotal: 476.19, taxable_amount: 476.19,
        cgst_amount: 11.9, sgst_amount: 11.9, igst_amount: 0, round_off: 0, grand_total: 500, refund_paid: 500, credit_to_balance: 0,
        return_items: [{ variant_id: line.variant_id, product_name: line.product_name, sku: line.sku, hsn_code: line.hsn_code, qty: 1, unit_price: 500, taxable_value: 476.19, gst_rate: 5, cgst: 11.9, sgst: 11.9, igst: 0, line_total: 500 }],
      });
      await billing.processReturnOrExchangeAction(back());
      const exchange = await billing.processReturnOrExchangeAction({ ...back(), refund_paid: 0, exchange_replacement: { variant_id: state.v8.id, qty: 1, payment_mode: "cash" } });
      expect(exchange.exchangeInvoiceId).toBeTruthy();

      const { getBillShareAction } = await import("@/actions/bill-share");
      const share = await getBillShareAction("invoice", state.cashBill);
      expect(share).toMatchObject({ ok: true });
      const token = (share as any).info.pdfUrl && (share as any).info.message.match(/api\/public\/bill\/(\S+)/)?.[1];
      expect(token).toBeTruthy();
      jar.clear();
      const route = await import("@/app/api/public/bill/[token]/route");
      const pdf = await ok(await call(route.GET, request(`/api/public/bill/${token}`), params({ token })), "public bill");
      expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString()).toBe("%PDF");
    });

    it("keeps expenses, closes the day, saves bill designs and syncs an offline counter", async () => {
      const billing = await import("@/actions/billing");
      const trash = await import("@/actions/trash");
      become("owner");
      const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
      await billing.recordExpenseAction({ branchId: state.branch, category: "Tea", amount: 50, mode: "cash", expenseDate: today });
      const expense = (await one("SELECT id FROM expenses")).id;
      await billing.updateExpenseAction({ id: expense, category: "Tea", amount: 70, mode: "cash" });
      await billing.deleteExpenseAction(expense);
      await trash.restoreTrashItemAction(await trashId(expense));
      expect(await num("SELECT amount FROM expenses")).toBe(70);
      await billing.closeDayCashAction({ branchId: state.branch, closeDate: today, countedCash: 1000 });

      await billing.saveBillTemplateAction({ name: "Thermal", format: "thermal_80mm", isDefault: false, config: { bill_category: "gst" } as any });
      await billing.savePosScreenLayoutAction({ layout: "list", show_thumbs: false, show_hsn_col: true, quick_pay_modes: ["cash"] });
      await billing.deleteBillTemplateAction((await one("SELECT id FROM bill_templates WHERE name = 'Thermal'")).id);

      const sync = await import("@/app/api/sync/route");
      const device = await (await ok(await call(sync.POST, request("/api/sync", { method: "POST", body: { action: "register_device", branch_id: state.branch, label: "Counter" } })), "register")).json();
      await ok(await call(sync.GET, request(`/api/sync?branch_id=${state.branch}`)), "pull");
      const payload = await bill([{ v: state.v8, qty: 1 }]);
      const before = await stock(state.v8.id);
      const owner = (await one("SELECT id FROM profiles WHERE tenant_id = $1 AND role = 'owner'", [state.tenant])).id;
      const entry = {
        idempotency_key: payload.idempotency_key, op: "create_invoice", user_id: owner, branch_id: state.branch,
        device_id: device.device_id, device_seq: device.next_seq,
        payload: { ...payload, offline: { device_id: device.device_id, device_seq: device.next_seq, offline_created_at: new Date().toISOString() } },
      };
      await ok(await call(sync.POST, request("/api/sync", { method: "POST", body: { entries: [entry] } })), "push");
      expect(await stock(state.v8.id)).toBe(before - 1);
    });
  });

  describe("purchases, ledgers, transfers and production", () => {
    it("records, edits, reverts, deletes, restores and purges a purchase bill", async () => {
      const inv = await import("@/actions/inventory");
      const r = await import("@/actions/bill-revisions");
      const trash = await import("@/actions/trash");
      become("owner");
      const before = await stock(state.v7.id);
      const made = await inv.recordPurchaseAction({
        branchId: state.branch, supplierId: state.supplier, billNumber: "AL-001", purchaseType: "finished_goods", paidAmount: 500,
        itcCgst: 0, itcSgst: 0, itcIgst: 0, items: [{ variant_id: state.v7.id, item_description: "Sandal 7", qty: 10, unit_cost: 200, gst_rate: 5, line_total: 2000 }],
      });
      expect(made).toMatchObject({ ok: true });
      state.po = (made as any).purchaseId;
      await inv.recordSupplierPaymentAction({ supplierId: state.supplier, amount: 300, mode: "bank_transfer" });
      expect((await inv.getSupplierHistoryAction(state.supplier)).length).toBe(1);
      const current = (await r.getPurchaseForEditAction(state.po))!;
      await r.updatePurchaseOrderAction(state.po, { billNumber: current.bill_number, paidAmount: current.paid_amount, items: [{ ...current.items[0], qty: 12 }] });
      expect(await stock(state.v7.id)).toBe(before + 12);
      const history: any = await r.getRevisionHistoryAction("purchase", state.po);
      const list: any[] = Array.isArray(history) ? history : history.revisions;
      await r.revertPurchaseOrderToVersionAction(state.po, list[0].id);
      expect(await stock(state.v7.id)).toBe(before + 10);
      await r.deletePurchaseOrderAction(state.po, "test");
      expect(await stock(state.v7.id)).toBe(before);
      await trash.restoreTrashItemAction(await trashId(state.po));
      expect(await stock(state.v7.id)).toBe(before + 10);
      await r.deletePurchaseOrderAction(state.po, "test");
      await trash.permanentlyDeleteTrashItemAction(await trashId(state.po));
      const again = await inv.recordPurchaseAction({
        branchId: state.branch, supplierId: state.supplier, billNumber: "AL-002", purchaseType: "finished_goods", paidAmount: 0,
        itcCgst: 0, itcSgst: 0, itcIgst: 0, items: [{ variant_id: state.v7.id, item_description: "Sandal 7", qty: 2, unit_cost: 200, gst_rate: 5, line_total: 400 }],
      });
      state.po = (again as any).purchaseId;
    });

    it("keeps party ledgers", async () => {
      const ledger = await import("@/actions/party-ledger");
      const r = await import("@/actions/bill-revisions");
      become("owner");
      const money = { partyType: "customer" as const, partyId: state.customer, amount: 250, mode: "cash" as const };
      await ledger.recordPartyMoneyTransactionAction({ ...money, direction: "add" });
      await ledger.recordPartyMoneyTransactionAction({ ...money, direction: "deduct" });
      const entry = {
        partyType: "customer" as const, partyId: state.customer, sourceType: "manual" as const, entryDate: new Date().toISOString().slice(0, 10),
        voucherNo: "M-1", particulars: "Opening balance", debit: 100, credit: 0, extraFields: {}, items: [],
      };
      await ledger.savePartyLedgerEntryAction(entry);
      const id = (await one("SELECT id FROM party_ledger_entries WHERE voucher_no = 'M-1'")).id;
      await ledger.savePartyLedgerEntryAction({ ...entry, id, particulars: "Opening balance, corrected", debit: 120 } as any);
      const revisions = await all("SELECT id FROM bill_revisions WHERE entity_type = 'ledger_entry' AND entity_id = $1 ORDER BY version_no DESC", [id]);
      if (revisions.length) await r.revertLedgerEntryToVersionAction(id, revisions[0].id);
      await ledger.deleteManualPartyLedgerEntryAction("customer", state.customer, id);
      expect(await num("SELECT COUNT(*) FROM party_ledger_entries WHERE id = $1", [id])).toBe(0);
    });

    it("transfers stock and runs a production batch", async () => {
      const inv = await import("@/actions/inventory");
      become("owner");
      state.transfer = await inv.createAndDispatchTransferAction({ fromBranchId: state.branch, toBranchId: state.branch2, items: [{ variant_id: state.v7.id, qty_sent: 5, transfer_price: 200, gst_rate: 5 }] });
      expect((await inv.getTransferItemsAction(state.transfer)).length).toBe(1);
      await inv.receiveTransferAction(state.transfer, [{ variant_id: state.v7.id, qty_received: 5 }]);
      expect(await stock(state.v7.id, state.branch2)).toBe(5);
      await inv.recordProductionBatchAction({ branchId: state.branch, stage: "cutting", items: [{ variant_id: state.v8.id, qty: 6, unit_cost: 180 }] });
      const batch = (await one("SELECT id FROM production_batches LIMIT 1")).id;
      for (const stage of ["stitching", "lasting", "finishing", "packed"] as const) {
        await inv.advanceProductionBatchStageAction(batch, stage);
      }
      expect(await inv.getCustomerHistoryAction(state.customer)).toBeTruthy();
    });
  });

  describe("screens, reports and downloads", () => {
    it("opens every shop page with the shop's data on it", async () => {
      become("owner");
      await open(import("@/app/dashboard/layout"));
      const shows: Array<[Promise<{ default: any }>, string, Record<string, unknown>?]> = [
        [import("@/app/dashboard/page"), "branch"],
        [import("@/app/dashboard/billing/page"), state.cashBill],
        [import("@/app/dashboard/billing/new/page"), "Leather Sandal"],
        [import("@/app/dashboard/billing/[id]/print/page"), "Alpha Footwear", { id: state.cashBill }],
        [import("@/app/dashboard/bill-designer/page"), "Bill Designs"],
        [import("@/app/dashboard/customers/page"), "Asha Traders"],
        [import("@/app/dashboard/customers/ledger/[type]/[id]/page"), "Asha Traders", { type: "customer", id: state.customer }],
        [import("@/app/dashboard/customers/ledger/[type]/[id]/page"), "Agra Leather", { type: "supplier", id: state.supplier }],
        [import("@/app/dashboard/suppliers/page"), "Agra Leather"],
        [import("@/app/dashboard/stock/page"), "Leather Sandal"],
        [import("@/app/dashboard/stock/import/page"), "Second Shop"],
        [import("@/app/dashboard/operations/page"), "Second Shop"],
        [import("@/app/dashboard/organisation/page"), "Counter One"],
        [import("@/app/dashboard/settings/page"), "Alpha Owner"],
        [import("@/app/dashboard/reports/page"), "Tea"],
        [import("@/app/dashboard/valuation/page"), "Leather Sandal"],
        [import("@/app/dashboard/storefront/page"), "Leather Sandal"],
        [import("@/app/dashboard/catalogue/page"), "Leather Sandal"],
        [import("@/app/dashboard/transfers/[id]/challan/page"), "Second Shop", { id: state.transfer }],
        [import("@/app/dashboard/enquiries/page"), ""],
        [import("@/app/dashboard/trash/page"), ""],
      ];
      for (const [load, text, props] of shows) {
        const page = await open(load, props);
        expect(page, `${text} ${JSON.stringify(props ?? {})}`).toContain(text);
      }
    }, 60_000);

    it("downloads exports, ledgers and PDFs", async () => {
      become("owner");
      const range = "from=2020-01-01&to=2035-01-01";
      const exports_ = await import("@/app/api/exports/[type]/route");
      for (const type of ["sales_register", "gstr1", "purchase_register", "hsn_summary", "eway_json", "irp_json"]) {
        const format = type.endsWith("json") ? "" : "&format=xlsx";
        await ok(await call(exports_.GET, request(`/api/exports/${type}?${range}${format}`), params({ type })), type);
      }
      const everything = await import("@/app/api/exports/all/route");
      await ok(await call(everything.GET, request("/api/exports/all?format=xlsx")), "whole shop");
      const valuation = await import("@/app/api/exports/stock-valuation/route");
      await ok(await call(valuation.GET, request("/api/exports/stock-valuation?format=xlsx")), "valuation");
      const ledger = await import("@/app/api/exports/party-ledger/[type]/[id]/route");
      for (const [type, id] of [["customer", state.customer], ["supplier", state.supplier]]) {
        await ok(await call(ledger.GET, request(`/api/exports/party-ledger/${type}/${id}?format=xlsx`), params({ type, id })), `${type} ledger`);
      }
      const docs = await import("@/app/api/documents/[type]/[id]/route");
      for (const [type, id] of [["invoice", state.cashBill], ["purchase", state.po], ["challan", state.transfer], ["catalogue", state.tenant]]) {
        await ok(await call(docs.GET, request(`/api/documents/${type}/${id}`), params({ type, id })), type);
      }
    }, 120_000);
  });

  describe("the public website and enquiries", () => {
    it("shows the shop and its catalogue, and takes enquiries", async () => {
      const storefront = await import("@/actions/storefront");
      const enquiries = await import("@/actions/enquiries");
      become("owner");
      await storefront.updateStorefrontConfigAction({ price_display: "retail", whatsapp_number: "919000000001", hero_title: "New Arrivals" } as any);
      await storefront.updateCatalogueSettingsAction({ catalogue_prices: ["wholesale"], whatsapp_number: "919000000001", show_sizes: true, show_brand: true, show_description: true, show_carton_info: true });
      await storefront.toggleProductWebFlagsAction(state.product, { is_published_web: true, is_new_arrival: true });
      await storefront.createQuickCatalogueItemAction({ modelCode: "QUICK-1", name: "Quick Item", retailPrice: 99, wholesalePrice: 80 });
      await enquiries.updateEnquirySettingsAction({ enquiryChannel: "both", whatsappNumber: "919000000001" });

      jar.clear();
      expect(await open(import("@/app/s/[slug]/page"), { slug: state.slug })).toContain("Leather Sandal");
      expect(await open(import("@/app/s/[slug]/catalogue/page"), { slug: state.slug })).toContain("Leather Sandal");
      expect(await open(import("@/app/s/[slug]/product/[id]/page"), { slug: state.slug, id: state.product })).toContain("Leather Sandal");
      await expect(open(import("@/app/c/[slug]/page"), { slug: state.slug })).rejects.toThrow("NOTFOUND");
      const catalogue = await import("@/app/api/public/catalogue/[slug]/route");
      await ok(await call(catalogue.GET, request(`/api/public/catalogue/${state.slug}?download=1`), params({ slug: state.slug })), "catalogue PDF");
      const enquiry = await import("@/app/api/public/storefront-enquiry/route");
      await ok(await call(enquiry.POST, request("/api/public/storefront-enquiry", { method: "POST", body: { slug: state.slug, customerName: "Buyer", customerContact: "9000000050" } })), "shop enquiry");
      const landing = await import("@/app/api/public/enquiry/route");
      await ok(await call(landing.POST, request("/api/public/enquiry", { method: "POST", body: { contact: "9000000060", business: "Gamma Stores" } })), "landing enquiry");
      const support = await import("@/app/api/public/support/route");
      expect(JSON.stringify(await (await ok(await support.GET(), "support")).json())).toContain("Help Desk");
      const platform = await import("@/app/api/platform/route");
      expect((await call(platform.GET, request("/api/platform?domain=unknown.example"))).status).toBe(403);

      become("owner");
      expect(await open(import("@/app/dashboard/enquiries/page"))).toContain("Buyer");
      await enquiries.setTenantEnquiryStatusAction((await one("SELECT id FROM tenant_enquiries")).id, "contacted");
      become("admin");
      const org = await import("@/actions/platform-org");
      await org.setEnquiryStatusAction((await one("SELECT id FROM landing_enquiries")).id, "contacted");
      expect(await open(import("@/app/platform/(console)/enquiries/page"))).toContain("Gamma Stores");
    }, 60_000);

    it("lets the Super Admin help inside a shop", async () => {
      const platform = await import("@/actions/platform");
      become("admin");
      await expect(platform.startImpersonationAction(state.tenant, "write")).rejects.toThrow("REDIRECT /dashboard");
      expect(await open(import("@/app/dashboard/stock/page"))).toContain("Leather Sandal");
      const billing = await import("@/actions/billing");
      await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v7, qty: 1 }]));
      await expect(platform.exitImpersonationAction()).rejects.toThrow("REDIRECT /platform");
      // A shop's own user can still open a bill the Super Admin made.
      become("owner");
      await open(import("@/app/dashboard/billing/page"));
    });
  });

  describe("the Windows app's calls to the website", () => {
    it("registers, links, checks in and publishes an online catalogue", async () => {
      const pc = { machineId: "machine-id-for-this-test-0001", machineCode: "NX-TEST-000001" };
      const send = async (load: Promise<{ POST: any }>, url: string, body: object) =>
        (await ok(await call((await load).POST, request(url, { method: "POST", body: { ...pc, ...body } })), url)).json();
      jar.clear();
      await send(import("@/app/api/desktop-cloud/register/route"), "/api/desktop-cloud/register", {
        businessName: "Delta Windows", verticalKey: "footwear", fullName: "Delta Owner", email: "delta@shop.test", password: PASSWORD, phone: "9000000070",
      });
      const delta = (await one("SELECT id FROM tenants WHERE name = 'Delta Windows'")).id;
      become("admin");
      const { reviewTenantKycAction } = await import("@/actions/platform");
      await reviewTenantKycAction({ tenantId: delta, decision: "approved", tier: "tier_4", amcRenewalDate: "2032-01-01" });
      jar.clear();
      const linked = await send(import("@/app/api/desktop-cloud/link/route"), "/api/desktop-cloud/link", { identifier: "delta@shop.test", password: PASSWORD });
      const deviceToken = linked.deviceToken as string;
      const synced = await send(import("@/app/api/desktop-cloud/sync/route"), "/api/desktop-cloud/sync", { deviceToken });
      expect(synced.license).toBeTruthy();
      const catalogue = (body: object) => send(import("@/app/api/desktop-cloud/catalogue/route"), "/api/desktop-cloud/catalogue", { deviceToken, ...body });
      expect(await catalogue({ action: "status" })).toMatchObject({ allowed: true });
      await catalogue({ action: "prepare", photos: [{ hash: "a".repeat(32), type: "image/jpeg", bytes: 1000 }] });
      await catalogue({
        action: "publish", title: "Delta Range", whatsapp: "919000000070",
        items: [{ name: "Boot", modelCode: "B1", category: null, description: null, price: 900, prices: [{ kind: "retail", amount: 900 }], isNew: true, photo: { hash: "a".repeat(32), type: "image/jpeg", bytes: 1000 } }],
      });
      const slug = (await one("SELECT slug FROM tenants WHERE id = $1", [delta])).slug;
      expect(await open(import("@/app/c/[slug]/page"), { slug })).toContain("Delta Range");
      await catalogue({ action: "unpublish" });
    });
  });

  describe("the daily job", () => {
    it("backs businesses up and clears what has expired", async () => {
      become("owner");
      const r = await import("@/actions/bill-revisions");
      const billing = await import("@/actions/billing");
      await r.deleteInvoiceAction(await billing.createOrFinalizeInvoiceAction(await bill([{ v: state.v7, qty: 1 }])));
      await db.query("UPDATE trash_items SET expires_at = now() - interval '1 day'");
      await db.query("UPDATE bill_revisions SET created_at = now() - interval '400 days' WHERE entity_id = $1", [state.cashBill]);
      await db.query("UPDATE audit_logs SET created_at = now() - interval '200 days' WHERE action = 'platform.tenant_provisioned'");
      await db.query(
        "INSERT INTO pending_uploads (tenant_id, bucket, key, expected_bytes, created_at) VALUES ($1, 'public', 'public/abandoned.webp', 10, now() - interval '2 days')",
        [state.tenant]
      );

      jar.clear();
      const cron = await import("@/app/api/cron/daily-backup/route");
      const res = await ok(await call(cron.GET, request("/api/cron/daily-backup", { headers: { authorization: `Bearer ${CRON_SECRET}` } })), "cron");
      const done = await res.json();
      expect(done).toMatchObject({ ok: true, failed: 0 });
      expect(done.saved).toBeGreaterThan(0);
      for (const [name, count] of Object.entries(done.housekeeping)) expect(count, name).toBeGreaterThan(0);
      expect(await num("SELECT COUNT(*) FROM tenant_backups WHERE tenant_id = $1", [state.tenant])).toBe(1);

      become("owner");
      const s = await import("@/actions/settings");
      await s.triggerManualBackupAction();
      await s.getBackupDownloadUrlAction((await one("SELECT id FROM tenant_backups WHERE tenant_id = $1 LIMIT 1", [state.tenant])).id);
      become("admin");
      const { runBackupNowAction } = await import("@/actions/backups");
      expect(await runBackupNowAction()).toMatchObject({ ran: true, failed: 0 });
    }, 60_000);
  });

  describe("one business cannot reach another", () => {
    const tenantTables = () =>
      all<{ t: string }>(
        `SELECT c.relname AS t FROM pg_class c
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
         WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' ORDER BY 1`
      );

    it("hides the other business's rows even from a query with no tenant filter", async () => {
      const { withTenantTx } = await import("@/lib/db");
      // Beta needs rows of its own, including a deleted bill's.
      await db.query(
        "INSERT INTO trash_items (tenant_id, entity_type, entity_id, title) VALUES ($1, 'expense', gen_random_uuid(), 'Beta only')",
        [state.other]
      );
      const tables = await tenantTables();
      expect(tables.length).toBeGreaterThan(35);
      const checked: string[] = [];
      for (const { t } of tables) {
        // Shared HSN codes have no business and are meant to be readable.
        const theirs = await num(`SELECT COUNT(*) FROM public.${t} WHERE tenant_id = $1`, [state.other]);
        const seen = await withTenantTx({ tenantId: state.tenant, isPlatformAdmin: false }, async (c) =>
          Number((await c.query(`SELECT COUNT(*) AS n FROM public.${t} WHERE tenant_id <> $1`, [state.tenant])).rows[0].n)
        );
        expect(seen, `${t}: rows of another business`).toBe(0);
        if (theirs > 0) checked.push(t);
      }
      expect(checked).toEqual(expect.arrayContaining(["branches", "profiles", "trash_items", "audit_logs", "tenant_renewal_payments"]));
      const ownTenants = await withTenantTx({ tenantId: state.tenant, isPlatformAdmin: false }, (c) => c.query("SELECT id FROM public.tenants"));
      expect(ownTenants.rows).toEqual([{ id: state.tenant }]);
      const payments = await withTenantTx({ tenantId: state.tenant, isPlatformAdmin: false }, (c) =>
        c.query("SELECT 1 FROM public.tenant_renewal_payments")
      );
      expect(payments.rows, "renewal payments are for the Super Admin only").toEqual([]);
    });

    it("shows nothing at all without a signed-in business", async () => {
      const { query } = await import("@/lib/db");
      for (const t of ["tenants", ...(await tenantTables()).map((r) => r.t)]) {
        const where = t === "hsn_codes" ? " WHERE tenant_id IS NOT NULL" : "";
        expect((await query(`SELECT COUNT(*)::int AS n FROM public.${t}${where}`)).rows[0].n, t).toBe(0);
      }
    });

    it("cannot write into the other business", async () => {
      const { withTenantTx } = await import("@/lib/db");
      const mine = { tenantId: state.tenant as string, isPlatformAdmin: false };
      const changed = await withTenantTx(mine, async (c) => {
        let total = 0;
        for (const sql of [
          "UPDATE public.branches SET name = 'taken' WHERE tenant_id = $1",
          "UPDATE public.profiles SET full_name = 'taken' WHERE tenant_id = $1",
          "DELETE FROM public.trash_items WHERE tenant_id = $1",
          "DELETE FROM public.branches WHERE tenant_id = $1",
          "UPDATE public.tenants SET name = 'taken' WHERE id = $1",
        ]) {
          total += (await c.query(sql, [state.other])).rowCount ?? 0;
        }
        return total;
      });
      expect(changed).toBe(0);
      for (const sql of [
        "INSERT INTO public.trash_items (tenant_id, entity_type, entity_id, title) VALUES ($1, 'expense', gen_random_uuid(), 'x')",
        "INSERT INTO public.customers (tenant_id, name) VALUES ($1, 'x')",
        "INSERT INTO public.tenant_renewal_payments (tenant_id, amount) VALUES ($1, 1)",
      ]) {
        await expect(withTenantTx(mine, (c) => c.query(sql, [state.other]))).rejects.toThrow("row-level security");
      }
      await expect(
        withTenantTx(mine, (c) => c.query("SELECT public.next_doc_number($1, $2, 'sale', 'X')", [state.other, state.branch]))
      ).rejects.toThrow("tenant mismatch");
      // These refusals are the point of this test.
      refused.splice(0);
    });
  });
});
