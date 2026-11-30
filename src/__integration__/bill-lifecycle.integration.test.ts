/**
 * Void, delete and restore in every possible order, against a real database.
 *
 *   npm run test:bills
 *
 * Each scenario starts with a few bills, then walks the whole graph of states: from
 * every state it tries every action (including the ones that must be refused), checks
 * that stock, balances, payments and the ledger still agree, and carries on from each
 * new state it finds. A savepoint undoes each step, so no order is left untried.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ client: null as null | PoolClient }));
const jar = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
  }),
  headers: async () => new Headers({ host: "127.0.0.1:3000" }),
}));
vi.mock("next/cache", () => ({ revalidatePath() {}, revalidateTag() {} }));

// While a scenario is running, every app transaction becomes a savepoint inside one
// outer transaction, so a whole branch of history can be undone afterwards.
vi.mock("@/lib/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...real,
    withTenantTx: (async (ctx, fn, options) => {
      const client = hoisted.client;
      if (!client) return real.withTenantTx(ctx, fn, options);
      await client.query("SAVEPOINT app_tx");
      try {
        await client.query(
          `SELECT set_config('app.tenant_id', $1, true), set_config('app.is_platform_admin', 'false', true),
                  set_config('app.allow_invoice_revision', 'false', true), set_config('app.exchange_bill', 'false', true)`,
          [ctx.tenantId ?? ""]
        );
        const result = await fn(client);
        await client.query("RELEASE SAVEPOINT app_tx");
        return result;
      } catch (err) {
        await client.query("ROLLBACK TO SAVEPOINT app_tx");
        await client.query("RELEASE SAVEPOINT app_tx");
        throw err;
      }
    }) as typeof real.withTenantTx,
  };
});

const enabled = Boolean(process.env.NEXUS_WINDOWS_TEST);
const OPENING_STOCK = 100;
const OPENING_CREDIT = 100;

let db: Pool;
const ids = { tenant: "", branch: "", owner: "", customer: "", supplier: "", v1: "", v2: "" };

type Row = Record<string, any>;
const q = async <T = Row>(sql: string, params: unknown[] = []): Promise<T[]> =>
  (await (hoisted.client ?? db).query(sql, params)).rows as T[];

/** One connection, one query at a time, like the app's own transaction wrapper. */
function serial(client: PoolClient): PoolClient {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    query: (...args: unknown[]) => {
      const run = () => (client.query as (...a: unknown[]) => Promise<unknown>).apply(client, args);
      const next = tail.then(run, run);
      tail = next.catch(() => undefined);
      return next;
    },
  } as unknown as PoolClient;
}

beforeAll(async () => {
  if (!enabled) return;
  // A database of its own, so nothing here can disturb the other feature tests.
  const admin = new Pool({ connectionString: process.env.DATABASE_URL });
  await admin.query("CREATE DATABASE bill_lifecycle");
  await admin.end();
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = "/bill_lifecycle";
  process.env.DATABASE_URL = url.toString();
  process.env.DEPLOYMENT_TARGET = "cloudflare";
  db = new Pool({ connectionString: url.toString() });
  const migrations = path.resolve(__dirname, "../../db/migrations");
  for (const file of fs.readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) {
    await db.query(fs.readFileSync(path.join(migrations, file), "utf8"));
  }

  const { withPlatformTx } = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { provisionSignupWorkspace } = await import("@/lib/tenants/provision-signup");
  const { signSessionToken, SESSION_COOKIE_NAME } = await import("@/lib/auth/crypto");
  const made = await withPlatformTx((client) =>
    provisionSignupWorkspace(client, {
      businessName: "Lifecycle Footwear",
      verticalKey: "footwear",
      ownerName: "Owner",
      email: "owner@lifecycle.test",
      passwordHash: "unused",
      phone: null,
      gstin: null,
      address: "Test Street",
      appChannel: "web",
      kycStatus: "approved",
      tier: "tier_4",
      featureOverrides: {},
      maxUsers: 10,
      maxBranches: 5,
      maxStorageMb: 100,
    })
  );
  ids.tenant = made.tenantId;
  ids.owner = made.userId;
  ids.branch = (await q("SELECT id FROM branches WHERE tenant_id = $1", [ids.tenant]))[0].id;
  jar.set(SESSION_COOKIE_NAME, await signSessionToken({ sub: ids.owner, tid: ids.tenant, role: "owner", pa: false, sv: 1 }));
  await db.query("UPDATE profiles SET session_version = 1 WHERE id = $1", [ids.owner]);

  ids.customer = (
    await q(
      "INSERT INTO customers (tenant_id, name, state_code, credit_balance) VALUES ($1, 'Asha Traders', '33', $2) RETURNING id",
      [ids.tenant, OPENING_CREDIT]
    )
  )[0].id;
  ids.supplier = (await q("INSERT INTO suppliers (tenant_id, name) VALUES ($1, 'Leather Co') RETURNING id", [ids.tenant]))[0].id;
  const product = (
    await q(
      "INSERT INTO products (tenant_id, name, model_code, hsn_code, gst_rate, uom) VALUES ($1, 'Shoe', 'SH1', '6403', 5, 'Pair') RETURNING id",
      [ids.tenant]
    )
  )[0].id;
  for (const [key, sku] of [["v1", "SH1-7"], ["v2", "SH1-8"]] as const) {
    ids[key] = (
      await q(
        "INSERT INTO product_variants (tenant_id, product_id, sku, selling_price, cost_price, avg_cost) VALUES ($1, $2, $3, 500, 300, 300) RETURNING id",
        [ids.tenant, product, sku]
      )
    )[0].id;
    await withPlatformTx((client) =>
      client.query("SELECT public.apply_stock_delta($1, $2, $3, $4, 'opening', 'opening', NULL, $5, false, NULL, NULL)", [
        ids.tenant,
        ids.branch,
        ids[key],
        OPENING_STOCK,
        ids.owner,
      ])
    );
  }
}, 120_000);

afterAll(async () => {
  if (!enabled) return;
  await db.end();
  await globalThis.__nexusPgPool?.end();
});

// ───────────────────────────── making bills ─────────────────────────────

interface Line {
  v?: "v1" | "v2";
  name?: string;
  qty: number;
}

async function billPayload(
  lines: Line[],
  options: {
    customer?: boolean;
    paid?: number;
    redeemed?: number;
    payments?: Array<{ mode: string; amount: number }>;
    type?: "sale" | "estimate_bill_of_supply";
    draft?: boolean;
  } = {}
) {
  const { calculateInvoiceGst } = await import("@/lib/gst/calculator");
  const type = options.type ?? "sale";
  const calc = calculateInvoiceGst({
    invoice_type: type,
    tax_mode: type === "estimate_bill_of_supply" ? "none" : "inclusive",
    branch_state_code: "33",
    place_of_supply_state_code: "33",
    bill_discount_type: null,
    bill_discount_value: 0,
    items: lines.map((l) => ({
      variant_id: l.v ? ids[l.v] : null,
      product_name: l.name ?? `Shoe ${l.v}`,
      sku: l.v ?? null,
      hsn_code: "6403",
      qty: l.qty,
      unit_price: 500,
      fallback_gst_rate: 5,
    })),
  });
  const redeemed = options.redeemed ?? 0;
  const paid = options.paid ?? calc.grand_total - redeemed;
  return {
    idempotency_key: crypto.randomUUID(),
    draft_id: null as string | null,
    is_draft: Boolean(options.draft),
    branch_id: ids.branch,
    invoice_type: type,
    customer_id: options.customer ? ids.customer : null,
    customer_snapshot: { name: options.customer ? "Asha Traders" : "Walk-In Customer", state_code: "33" },
    tax_mode: type === "estimate_bill_of_supply" ? "none" : "inclusive",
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
    paid_amount: paid,
    credit_redeemed: redeemed,
    items: calc.items,
    payments: options.payments ?? (paid > 0 ? [{ mode: "cash", amount: paid }] : []),
  };
}

async function makeBill(lines: Line[], options: Parameters<typeof billPayload>[1] = {}) {
  const billing = await import("@/actions/billing");
  return billing.createOrFinalizeInvoiceAction(await billPayload(lines, options));
}

// ───────────────────────────── reading state ─────────────────────────────

const invoiceRow = async (id: string) => (await q("SELECT * FROM invoices WHERE id = $1", [id]))[0] as Row | undefined;
const trashRow = async (id: string) =>
  (await q("SELECT * FROM trash_items WHERE entity_id::text = $1", [id]))[0] as Row | undefined;
const latestRevision = async (id: string, action: string) =>
  (
    await q("SELECT id, before_snapshot FROM bill_revisions WHERE entity_id::text = $1 AND action = $2 ORDER BY version_no DESC LIMIT 1", [
      id,
      action,
    ])
  )[0] as Row | undefined;

/** Everything that must come back unchanged after delete then restore. */
async function wholeBill(id: string) {
  const [header] = await q("SELECT to_jsonb(i) AS j FROM invoices i WHERE id = $1", [id]);
  const items = await q(
    "SELECT to_jsonb(x) - 'id' AS j FROM invoice_items x WHERE invoice_id = $1 ORDER BY line_no NULLS LAST, product_name, qty",
    [id]
  );
  const payments = await q(
    "SELECT to_jsonb(x) - 'id' AS j FROM invoice_payments x WHERE invoice_id = $1 ORDER BY paid_at, mode, amount",
    [id]
  );
  const notes = await q(
    "SELECT to_jsonb(x) - 'id' - 'updated_at' - 'created_at' AS j FROM party_ledger_entries x WHERE source_type = 'invoice' AND source_id = $1",
    [id]
  );
  return { header: header?.j, items: items.map((r) => r.j), payments: payments.map((r) => r.j), ledgerNotes: notes.map((r) => r.j) };
}

async function wholePurchase(id: string) {
  const [header] = await q("SELECT to_jsonb(p) AS j FROM purchase_orders p WHERE id = $1", [id]);
  const items = await q("SELECT to_jsonb(x) - 'id' AS j FROM purchase_items x WHERE purchase_order_id = $1 ORDER BY item_description", [id]);
  const payments = await q("SELECT to_jsonb(x) - 'id' AS j FROM supplier_payments x WHERE purchase_order_id = $1 ORDER BY paid_at, mode", [id]);
  const notes = await q(
    "SELECT to_jsonb(x) - 'id' - 'updated_at' - 'created_at' AS j FROM party_ledger_entries x WHERE source_type = 'purchase' AND source_id = $1",
    [id]
  );
  return { header: header?.j, items: items.map((r) => r.j), payments: payments.map((r) => r.j), ledgerNotes: notes.map((r) => r.j) };
}

/** A short description of the business state. Two paths reaching the same one need exploring only once. */
async function fingerprint(): Promise<string> {
  const [row] = await q(
    `SELECT json_build_object(
       'inv', (SELECT json_agg(json_build_array(COALESCE(i.invoice_number, i.id::text), i.status, i.grand_total, i.paid_amount,
                 i.due_amount, i.credit_redeemed, i.has_oversold, i.customer_id,
                 (SELECT json_agg(json_build_array(variant_id, qty) ORDER BY variant_id, qty) FROM invoice_items WHERE invoice_id = i.id),
                 (SELECT json_agg(json_build_array(mode, amount) ORDER BY mode, amount) FROM invoice_payments WHERE invoice_id = i.id))
               ORDER BY COALESCE(i.invoice_number, i.id::text)) FROM invoices i),
       'po', (SELECT json_agg(json_build_array(p.id, p.total_amount, p.paid_amount,
                 (SELECT json_agg(json_build_array(variant_id, qty) ORDER BY variant_id, qty) FROM purchase_items WHERE purchase_order_id = p.id),
                 (SELECT json_agg(json_build_array(mode, amount) ORDER BY mode, amount) FROM supplier_payments WHERE purchase_order_id = p.id))
               ORDER BY p.id) FROM purchase_orders p),
       'trash', (SELECT json_agg(json_build_array(entity_id, snapshot->>'status', snapshot->'due_removed', snapshot->'stock_removed',
                 snapshot->'items', snapshot->'paid_amount') ORDER BY entity_id) FROM trash_items),
       'cust', (SELECT json_agg(json_build_array(current_due, credit_balance, is_active)) FROM customers),
       'sup', (SELECT json_agg(json_build_array(id, current_due)) FROM suppliers),
       'stock', (SELECT json_agg(json_build_array(variant_id, quantity) ORDER BY variant_id) FROM branch_stock),
       'notes', (SELECT json_agg(json_build_array(source_id, voucher_no) ORDER BY source_id) FROM party_ledger_entries WHERE source_id IS NOT NULL),
       'undo', (SELECT json_agg(x ORDER BY x->>0) FROM (
                  SELECT DISTINCT ON (entity_id) json_build_array(entity_id, before_snapshot->'items', before_snapshot->'paid_amount') AS x
                  FROM bill_revisions WHERE action = 'edited' ORDER BY entity_id, version_no DESC) u)
     )::text AS f`
  );
  return row.f;
}

// ───────────────────────────── rules that must always hold ─────────────────────────────

const near = (a: unknown, b: unknown) => Math.abs(Number(a) - Number(b)) < 0.005;

async function brokenRules(): Promise<string[]> {
  const broken: string[] = [];

  const stock = await q(
    `SELECT v.id, v.sku,
       (SELECT COALESCE(SUM(quantity), 0) FROM branch_stock WHERE variant_id = v.id) AS shelf,
       (SELECT COALESCE(SUM(change_qty), 0) FROM stock_ledger WHERE variant_id = v.id) AS ledger,
       (SELECT COALESCE(SUM(CASE WHEN i.invoice_type = 'return_credit_note' THEN -ii.qty ELSE ii.qty END), 0)
          FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
         WHERE ii.variant_id = v.id AND i.status NOT IN ('draft', 'cancelled')) AS sold,
       (SELECT COALESCE(SUM(pi.qty), 0) FROM purchase_items pi JOIN purchase_orders po ON po.id = pi.purchase_order_id
         WHERE pi.variant_id = v.id AND EXISTS (SELECT 1 FROM stock_ledger s WHERE s.ref_id = po.id)) AS bought
     FROM product_variants v ORDER BY v.sku`
  );
  for (const s of stock) {
    const expected = OPENING_STOCK - Number(s.sold) + Number(s.bought);
    if (!near(s.shelf, expected)) broken.push(`stock of ${s.sku} is ${Number(s.shelf)}, bills say ${expected}`);
    if (!near(s.shelf, s.ledger)) broken.push(`stock of ${s.sku} differs from its stock history`);
  }

  const orphans = await q(
    `SELECT s.ref_id FROM stock_ledger s
     WHERE s.ref_type IN ('invoice', 'invoice_delete', 'invoice_cancel')
       AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.id = s.ref_id AND i.status NOT IN ('draft', 'cancelled'))
     GROUP BY s.ref_id, s.variant_id HAVING SUM(s.change_qty) <> 0`
  );
  if (orphans.length) broken.push("a voided or deleted bill still holds stock");

  const [c] = await q("SELECT current_due, credit_balance, is_active FROM customers WHERE id = $1", [ids.customer]);
  const [owed] = await q(
    `SELECT COALESCE(SUM(due_amount), 0) AS due FROM invoices
     WHERE customer_id = $1 AND status NOT IN ('draft', 'cancelled')`,
    [ids.customer]
  );
  if (!near(c.current_due, owed.due)) broken.push(`customer due is ${c.current_due}, open bills total ${owed.due}`);
  if (Number(owed.due) > 0 && !c.is_active) broken.push("customer who owes money is hidden from the list");
  const { loadPartyLedger } = await import("@/lib/ledger/party-ledger");
  const statement = await loadPartyLedger(hoisted.client ?? (db as unknown as PoolClient), ids.tenant, "customer", ids.customer);
  const expectedLedger = Number(c.current_due) - Number(c.credit_balance) + OPENING_CREDIT;
  if (!near(statement!.closingBalance, expectedLedger)) {
    broken.push(`ledger closes at ${statement!.closingBalance}, balances say ${expectedLedger}`);
  }

  const bills = await q(
    `SELECT i.invoice_number AS no, i.status, i.invoice_type AS type, i.grand_total AS total, i.paid_amount AS paid,
            i.due_amount AS due, i.credit_redeemed AS redeemed,
            (SELECT COALESCE(SUM(amount), 0) FROM invoice_payments WHERE invoice_id = i.id) AS received
     FROM invoices i`
  );
  for (const b of bills) {
    if (b.type === "return_credit_note" || b.status === "draft") continue;
    if (!near(b.received, b.paid)) broken.push(`bill ${b.no}: payments ${b.received} differ from paid ${b.paid}`);
    if (b.status === "cancelled") continue;
    const want = Number(b.due) === 0 ? "paid" : Number(b.paid) + Number(b.redeemed) > 0 ? "partial" : "unpaid";
    if (b.status !== want) broken.push(`bill ${b.no}: status ${b.status}, amounts say ${want}`);
  }

  const [both] = await q(
    `SELECT (SELECT COUNT(*) FROM trash_items t WHERE EXISTS (SELECT 1 FROM invoices i WHERE i.id = t.entity_id)
               OR EXISTS (SELECT 1 FROM purchase_orders p WHERE p.id = t.entity_id))::int AS live,
            (SELECT COUNT(*) - COUNT(DISTINCT entity_id) FROM trash_items)::int AS twice`
  );
  if (both.live) broken.push("a bill is both live and in Trash");
  if (both.twice) broken.push("a bill is in Trash twice");

  const suppliers = await q(
    `SELECT s.current_due AS due,
       (SELECT COALESCE(SUM(total_amount - paid_amount), 0) FROM purchase_orders WHERE supplier_id = s.id) AS owed
     FROM suppliers s`
  );
  for (const s of suppliers) if (!near(s.due, s.owed)) broken.push(`supplier due is ${s.due}, purchase bills say ${s.owed}`);
  const paidOut = await q(
    `SELECT p.paid_amount AS paid, (SELECT COALESCE(SUM(amount), 0) FROM supplier_payments WHERE purchase_order_id = p.id) AS sent
     FROM purchase_orders p`
  );
  for (const p of paidOut) if (!near(p.paid, p.sent)) broken.push(`purchase payments ${p.sent} differ from paid ${p.paid}`);

  return broken;
}

// ───────────────────────────── the walk through every order ─────────────────────────────

/** What a bill looked like just before it was deleted. */
type Memory = ReadonlyMap<string, unknown>;

interface Step {
  name: string;
  /** Left out when the button could never be pressed in this state. */
  allowed: () => Promise<boolean>;
  run: () => Promise<unknown>;
  /** Extra checks after the step succeeds; returns the new memory. */
  after?: (memory: Memory) => Promise<{ memory: Memory; broken: string[] }>;
  before?: (memory: Memory) => Promise<Memory>;
}

/** Messages a shop owner must never be shown. */
const RAW_ERROR = /violates|duplicate key|Cannot read|is not iterable|undefined|syntax error|invalid input|NaN/i;

function differences(a: any, b: any, at = ""): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === "object" && typeof b === "object") {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => differences(a[k], b[k], at ? `${at}.${k}` : k));
  }
  return [at];
}

async function explore(setup: () => Promise<Step[]>) {
  const raw = await db.connect();
  hoisted.client = serial(raw);
  const client = hoisted.client;
  const failures = new Map<string, string>();
  const seen = new Set<string>();
  let tried = 0;
  let node = 0;
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [ids.tenant]);
    const steps = await setup();
    expect(await brokenRules()).toEqual([]);

    const walk = async (history: string[], memory: Memory): Promise<void> => {
      const state = await fingerprint();
      if (seen.has(state)) return;
      seen.add(state);
      for (const step of steps) {
        const allowed = await step.allowed();
        const point = `walk_${++node}`;
        await client.query(`SAVEPOINT ${point}`);
        const trail = [...history, step.name].join(" > ");
        const fail = (what: string) => {
          const key = `${step.name}: ${what}`;
          const earlier = failures.get(key);
          if (!earlier || earlier.length > trail.length) failures.set(key, trail);
        };
        const remembered = step.before ? await step.before(memory) : memory;
        let error: string | null = null;
        tried++;
        try {
          await step.run();
        } catch (err) {
          error = err instanceof Error ? err.message : String(err);
        }
        if (error && allowed) fail(`refused although it should work (${error})`);
        if (!error && !allowed) fail("went through although it should be refused");
        if (error && RAW_ERROR.test(error)) fail(`unreadable error: ${error}`);
        if (!error) {
          let next = remembered;
          const broken = await brokenRules();
          if (step.after) {
            const extra = await step.after(next);
            next = extra.memory;
            broken.push(...extra.broken);
          }
          broken.forEach(fail);
          // A broken state would only repeat the same complaint further down.
          if (!broken.length && history.length < 40) await walk([...history, step.name], next);
        }
        await client.query(`ROLLBACK TO SAVEPOINT ${point}`);
        await client.query(`RELEASE SAVEPOINT ${point}`);
      }
    };
    await walk([], new Map());
  } finally {
    await raw.query("ROLLBACK");
    hoisted.client = null;
    raw.release();
  }
  console.log(`      ${seen.size} different states, ${tried} actions tried, ${failures.size} problems`);
  expect([...failures].map(([what, trail]) => `${what}\n    after: ${trail}`)).toEqual([]);
}

// ───────────────────────────── actions on a sales bill ─────────────────────────────

type Action = "void" | "delete" | "restore" | "purge" | "edit" | "revert" | "undoRestore" | "receive" | "return" | "finalise" | "deleteDraft";
const CORE: Action[] = ["void", "delete", "restore", "purge"];

function billSteps(label: string, id: string, actions: Action[], options: { trash?: boolean } = {}): Step[] {
  const trashOn = options.trash ?? true;
  const live = async () => {
    const row = await invoiceRow(id);
    return row && !["draft", "cancelled"].includes(row.status) ? row : undefined;
  };
  const hasReturn = async () => (await q("SELECT 1 FROM invoices WHERE parent_invoice_id = $1", [id])).length > 0;
  const editable = async () => Boolean(await live()) && !(await hasReturn());
  // The first product on the bill, counting every line it appears on.
  const leftToReturn = async () =>
    (
      await q(
        `SELECT ii.variant_id, ii.product_name, ii.sku, ii.hsn_code,
                SUM(ii.qty) - COALESCE((SELECT SUM(r.qty) FROM invoice_items r JOIN invoices c ON c.id = r.invoice_id
                                         WHERE c.parent_invoice_id = $1 AND r.variant_id = ii.variant_id), 0) AS left
         FROM invoice_items ii WHERE ii.invoice_id = $1 AND ii.variant_id IS NOT NULL
         GROUP BY ii.variant_id, ii.product_name, ii.sku, ii.hsn_code ORDER BY MIN(ii.line_no) LIMIT 1`,
        [id]
      )
    )[0] as Row | undefined;

  const all: Record<Action, Omit<Step, "name">> = {
    void: {
      allowed: async () => {
        const row = await invoiceRow(id);
        return Boolean(row) && row!.status !== "cancelled" && !(await hasReturn());
      },
      run: async () => (await import("@/actions/billing")).cancelInvoiceAction(id, "test"),
    },
    delete: {
      allowed: async () => Boolean(await invoiceRow(id)) && !(await hasReturn()),
      before: async (memory) => new Map(memory).set(id, await wholeBill(id)),
      run: async () => (await import("@/actions/bill-revisions")).deleteInvoiceAction(id, "test"),
      after: async (memory) => {
        const broken: string[] = [];
        if (await invoiceRow(id)) broken.push("deleted bill is still there");
        if (Boolean(await trashRow(id)) !== trashOn) broken.push(trashOn ? "deleted bill is not in Trash" : "bill went to a Trash that is off");
        return { memory, broken };
      },
    },
    restore: {
      allowed: async () => {
        const item = await trashRow(id);
        if (!item) return false;
        const snap = item.snapshot as Row;
        if (!snap.customer_id || ["draft", "cancelled"].includes(snap.status) || !Number(snap.credit_redeemed)) return true;
        const [c] = await q("SELECT credit_balance FROM customers WHERE id = $1", [snap.customer_id]);
        return Number(c.credit_balance) >= Number(snap.credit_redeemed);
      },
      run: async () => {
        const item = await trashRow(id);
        if (!item) throw new Error("Nothing in Trash for this bill.");
        await (await import("@/actions/trash")).restoreTrashItemAction(item.id);
      },
      after: async (memory) => ({
        memory,
        broken: differences(memory.get(id), await wholeBill(id)).map((field) => `restore changed ${field}`),
      }),
    },
    purge: {
      allowed: async () => Boolean(await trashRow(id)),
      run: async () => {
        const item = await trashRow(id);
        if (!item) throw new Error("Nothing in Trash for this bill.");
        await (await import("@/actions/trash")).permanentlyDeleteTrashItemAction(item.id);
      },
    },
    edit: {
      allowed: editable,
      run: async () => {
        const row = await invoiceRow(id);
        if (!row) throw new Error("Bill not found.");
        const items = await q("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY line_no", [id]);
        const payments = await q("SELECT mode, amount FROM invoice_payments WHERE invoice_id = $1 ORDER BY mode", [id]);
        const lines: Line[] = items.map((it, n) => ({
          v: it.variant_id === ids.v1 ? "v1" : it.variant_id === ids.v2 ? "v2" : undefined,
          name: it.product_name,
          qty: n === 0 ? (Number(it.qty) === 2 ? 3 : 2) : Number(it.qty),
        }));
        const total = lines.reduce((s, l) => s + l.qty * 500, 0);
        const redeemed = Number(row.credit_redeemed);
        const paid = Math.min(Number(row.paid_amount), total - redeemed);
        let room = paid;
        const kept = payments
          .map((p) => {
            const amount = Math.min(room, Number(p.amount));
            room -= amount;
            return { mode: p.mode as string, amount };
          })
          .filter((p) => p.amount > 0);
        await (await import("@/actions/bill-revisions")).updateFinalizedInvoiceAction(
          id,
          await billPayload(lines, {
            customer: Boolean(row.customer_id),
            type: row.invoice_type,
            paid,
            redeemed,
            payments: kept,
          })
        );
      },
    },
    revert: {
      allowed: async () => (await editable()) && Boolean(await latestRevision(id, "edited")),
      run: async () => {
        const revision = await latestRevision(id, "edited");
        if (!revision) throw new Error("No earlier version.");
        await (await import("@/actions/bill-revisions")).revertInvoiceToVersionAction(id, revision.id);
      },
    },
    // The History window also lists "Restored from Trash" and "Cancelled" entries.
    undoRestore: {
      allowed: async () => false,
      run: async () => {
        const revision = (await latestRevision(id, "reverted")) ?? (await latestRevision(id, "cancelled"));
        if (!revision || revision.before_snapshot?.items) throw new Error("No such history entry.");
        await (await import("@/actions/bill-revisions")).revertInvoiceToVersionAction(id, revision.id);
      },
    },
    receive: {
      allowed: async () => Number((await live())?.due_amount ?? 0) > 0,
      run: async () => {
        const row = await invoiceRow(id);
        await (await import("@/actions/billing")).collectCustomerDueAction({
          customerId: row?.customer_id ?? null,
          invoiceId: id,
          amount: Number(row?.due_amount) || 1,
          mode: "upi",
        });
      },
    },
    return: {
      allowed: async () => {
        const row = await live();
        return Boolean(row) && row!.invoice_type !== "return_credit_note" && Number((await leftToReturn())?.left ?? 0) > 0;
      },
      run: async () => {
        const row = await invoiceRow(id);
        const line = await leftToReturn();
        const total = 500;
        const taxable = Math.round((total * 10000) / 105) / 100;
        const half = Math.round((total - total / 1.05) * 50) / 100;
        await (await import("@/actions/billing")).processReturnOrExchangeAction({
          idempotency_key: crypto.randomUUID(),
          parent_invoice_id: id,
          subtotal: taxable,
          taxable_amount: taxable,
          cgst_amount: half,
          sgst_amount: half,
          igst_amount: 0,
          round_off: 0,
          grand_total: total,
          refund_paid: row?.customer_id ? 0 : total,
          credit_to_balance: row?.customer_id ? total : 0,
          return_items: [
            {
              variant_id: line?.variant_id ?? ids.v1,
              product_name: line?.product_name ?? "Shoe",
              sku: line?.sku ?? null,
              hsn_code: "6403",
              qty: 1,
              unit_price: total,
              taxable_value: taxable,
              gst_rate: 5,
              cgst: half,
              sgst: half,
              igst: 0,
              line_total: total,
            },
          ],
        });
      },
    },
    finalise: {
      allowed: async () => (await invoiceRow(id))?.status === "draft",
      run: async () => {
        const items = await q("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY line_no", [id]);
        const payload = await billPayload(
          items.map((it) => ({ v: it.variant_id === ids.v1 ? "v1" : "v2", qty: Number(it.qty) })),
          {}
        );
        await (await import("@/actions/billing")).createOrFinalizeInvoiceAction({ ...payload, draft_id: id });
      },
    },
    deleteDraft: {
      allowed: async () => (await invoiceRow(id))?.status === "draft",
      run: async () => {
        if ((await invoiceRow(id))?.status !== "draft") throw new Error("Not a held bill.");
        await (await import("@/actions/billing")).deleteDraftInvoiceAction(id);
      },
    },
  };
  return actions.map((action) => ({ name: `${action} ${label}`, ...all[action] }));
}

const EVERYTHING: Action[] = [...CORE, "edit", "revert", "undoRestore", "receive", "return"];

/** Transport details typed on the customer's ledger for one bill. */
async function annotate(partyType: "customer" | "supplier", sourceId: string) {
  const { savePartyLedgerEntryAction } = await import("@/actions/party-ledger");
  await savePartyLedgerEntryAction({
    partyType,
    partyId: partyType === "customer" ? ids.customer : ids.supplier,
    sourceType: partyType === "customer" ? "invoice" : "purchase",
    sourceId,
    entryDate: "2026-01-15T00:00:00.000Z",
    voucherNo: "LR-77",
    particulars: "Sent by lorry",
    debit: 0,
    credit: 0,
    extraFields: { transport: "VRL" },
    items: [],
  });
}

describe.skipIf(!enabled).sequential("sales bills: void, delete and restore in every order", () => {
  it("a paid walk-in bill", { timeout: 600_000 }, async () => {
    await explore(async () => billSteps("bill", await makeBill([{ v: "v1", qty: 2 }]), EVERYTHING));
  });

  it("a part-paid customer bill with store credit, split payment, a repeated item and ledger notes", { timeout: 600_000 }, async () => {
    await explore(async () => {
      const id = await makeBill([{ v: "v1", qty: 2 }, { v: "v1", qty: 1 }, { name: "Polish", qty: 1 }], {
        customer: true,
        redeemed: OPENING_CREDIT,
        paid: 700,
        payments: [{ mode: "cash", amount: 400 }, { mode: "upi", amount: 300 }],
      });
      await annotate("customer", id);
      return billSteps("bill", id, EVERYTHING);
    });
  });

  it("an unpaid Normal bill", { timeout: 600_000 }, async () => {
    await explore(async () =>
      billSteps(
        "bill",
        await makeBill([{ v: "v1", qty: 2 }], { customer: true, paid: 0, type: "estimate_bill_of_supply" }),
        EVERYTHING
      )
    );
  });

  it("a held (draft) bill", { timeout: 600_000 }, async () => {
    await explore(async () =>
      billSteps("held bill", await makeBill([{ v: "v1", qty: 2 }], { draft: true, paid: 0 }), [...CORE, "finalise", "deleteDraft"])
    );
  });

  it("an offline bill that sold more than the stock", { timeout: 600_000 }, async () => {
    await explore(async () => {
      const [device] = await q(
        "INSERT INTO devices (tenant_id, branch_id, device_no, label) VALUES ($1, $2, 1, 'Counter') RETURNING id",
        [ids.tenant, ids.branch]
      );
      const payload = {
        ...(await billPayload([{ v: "v1", qty: OPENING_STOCK + 5 }])),
        created_by: ids.owner,
        offline: { device_id: device.id, device_seq: 1, offline_created_at: "2026-01-10T05:00:00.000Z" },
      };
      const [made] = await q("SELECT public.create_invoice_atomic($1, $2::jsonb) AS id", [ids.tenant, JSON.stringify(payload)]);
      return billSteps("offline bill", made.id, CORE);
    });
  });

  it("with the Trash feature switched off, delete is final", { timeout: 600_000 }, async () => {
    await db.query(`UPDATE tenants SET feature_overrides = '{"trash_bin": false}'::jsonb WHERE id = $1`, [ids.tenant]);
    try {
      await explore(async () =>
        billSteps("bill", await makeBill([{ v: "v1", qty: 2 }], { customer: true, paid: 0 }), CORE, { trash: false })
      );
    } finally {
      await db.query("UPDATE tenants SET feature_overrides = '{}'::jsonb WHERE id = $1", [ids.tenant]);
    }
  });

  it("two customer bills and a later one that spends the store credit, in every interleaving", { timeout: 600_000 }, async () => {
    await explore(async () => {
      const a = await makeBill([{ v: "v1", qty: 2 }], { customer: true, redeemed: OPENING_CREDIT, paid: 300 });
      const b = await makeBill([{ v: "v2", qty: 1 }], { customer: true, paid: 0 });
      const spend: Step = {
        name: "spend the credit on bill C",
        allowed: async () => true,
        run: async () => {
          const [c] = await q("SELECT credit_balance FROM customers WHERE id = $1", [ids.customer]);
          if (Number(c.credit_balance) < OPENING_CREDIT || (await q("SELECT 1 FROM invoices WHERE notes = 'C'")).length) {
            return;
          }
          const payload = await billPayload([{ v: "v2", qty: 1 }], { customer: true, redeemed: OPENING_CREDIT, paid: 400 });
          await (await import("@/actions/billing")).createOrFinalizeInvoiceAction({ ...payload, notes: "C" });
        },
      };
      return [...billSteps("A", a, [...CORE, "receive"]), ...billSteps("B", b, CORE), spend];
    });
  });

  it("a deleted customer comes back with their restored bill", { timeout: 600_000 }, async () => {
    await explore(async () => {
      const id = await makeBill([{ v: "v1", qty: 2 }], { customer: true, paid: 0 });
      const hide: Step = {
        name: "delete the customer",
        allowed: async () => true,
        run: async () => {
          // The screen only offers this once nothing is owed.
          const [c] = await q("SELECT current_due FROM customers WHERE id = $1", [ids.customer]);
          if (Number(c.current_due) > 0) return;
          await (await import("@/actions/inventory")).deleteCustomerAction(ids.customer);
        },
      };
      return [...billSteps("bill", id, CORE), hide];
    });
  });
});

describe.skipIf(!enabled).sequential("purchase bills: delete and restore in every order", () => {
  async function makePurchase(paid: number, paidMode: "cash" | "upi") {
    const { recordPurchaseAction } = await import("@/actions/inventory");
    const result = await recordPurchaseAction({
      branchId: ids.branch,
      supplierId: ids.supplier,
      billNumber: `P-${crypto.randomUUID().slice(0, 6)}`,
      purchaseType: "finished_goods",
      paidAmount: paid,
      paidMode,
      itcCgst: 0,
      itcSgst: 0,
      itcIgst: 0,
      items: [{ variant_id: ids.v1, item_description: "Shoe 7", qty: 10, unit_cost: 300, gst_rate: 5, line_total: 3000 }],
    });
    if (!result.ok) throw new Error(result.error);
    return (await q("SELECT id FROM purchase_orders ORDER BY created_at DESC, bill_number DESC"))
      .map((r) => r.id as string)
      .find((id) => !made.has(id))!;
  }
  const made = new Set<string>();
  async function newPurchase(paid: number, paidMode: "cash" | "upi") {
    const id = await makePurchase(paid, paidMode);
    made.add(id);
    return id;
  }

  const po = async (id: string) => (await q("SELECT * FROM purchase_orders WHERE id = $1", [id]))[0] as Row | undefined;

  function purchaseSteps(label: string, id: string, withEdit: boolean): Step[] {
    const steps: Step[] = [
      {
        name: `delete ${label}`,
        allowed: async () => Boolean(await po(id)),
        before: async (memory) => new Map(memory).set(id, await wholePurchase(id)),
        run: async () => (await import("@/actions/bill-revisions")).deletePurchaseOrderAction(id),
      },
      {
        name: `restore ${label}`,
        allowed: async () => Boolean(await trashRow(id)),
        run: async () => {
          const item = await trashRow(id);
          if (!item) throw new Error("Nothing in Trash for this bill.");
          await (await import("@/actions/trash")).restoreTrashItemAction(item.id);
        },
        after: async (memory) => ({
          memory,
          broken: differences(memory.get(id), await wholePurchase(id)).map((field) => `restore changed ${field}`),
        }),
      },
      {
        name: `purge ${label}`,
        allowed: async () => Boolean(await trashRow(id)),
        run: async () => {
          const item = await trashRow(id);
          if (!item) throw new Error("Nothing in Trash for this bill.");
          await (await import("@/actions/trash")).permanentlyDeleteTrashItemAction(item.id);
        },
      },
    ];
    if (!withEdit) return steps;
    return [
      ...steps,
      {
        name: `edit ${label}`,
        allowed: async () => Boolean(await po(id)),
        run: async () => {
          const row = await po(id);
          if (!row) throw new Error("Purchase bill not found.");
          const [item] = await q("SELECT qty FROM purchase_items WHERE purchase_order_id = $1", [id]);
          const qty = Number(item.qty) === 10 ? 12 : 10;
          await (await import("@/actions/bill-revisions")).updatePurchaseOrderAction(id, {
            billNumber: row.bill_number,
            paidAmount: Number(row.paid_amount),
            items: [{ variant_id: ids.v1, item_description: "Shoe 7", qty, unit_cost: 300, gst_rate: 5, line_total: qty * 300 }],
          });
        },
      },
      {
        name: `revert ${label}`,
        allowed: async () => Boolean(await po(id)) && Boolean(await latestRevision(id, "edited")),
        run: async () => {
          const revision = await latestRevision(id, "edited");
          if (!revision) throw new Error("No earlier version.");
          await (await import("@/actions/bill-revisions")).revertPurchaseOrderToVersionAction(id, revision.id);
        },
      },
      {
        name: `undo the restore of ${label}`,
        allowed: async () => false,
        run: async () => {
          const revision = await latestRevision(id, "reverted");
          if (!revision || revision.before_snapshot?.items) throw new Error("No such history entry.");
          await (await import("@/actions/bill-revisions")).revertPurchaseOrderToVersionAction(id, revision.id);
        },
      },
    ];
  }

  it("a part-paid purchase with ledger notes", { timeout: 600_000 }, async () => {
    await explore(async () => {
      const id = await newPurchase(1000, "upi");
      await annotate("supplier", id);
      return purchaseSteps("purchase", id, true);
    });
  });

  it("two purchases and deleting the supplier, in every interleaving", { timeout: 600_000 }, async () => {
    await explore(async () => {
      const a = await newPurchase(1000, "upi");
      const b = await newPurchase(0, "cash");
      const dropSupplier: Step = {
        name: "delete the supplier",
        allowed: async () => true,
        run: async () => {
          const result = await (await import("@/actions/inventory")).deleteSupplierAction(ids.supplier);
          const [held] = await q(
            `SELECT (SELECT COUNT(*) FROM purchase_orders) + (SELECT COUNT(*) FROM trash_items WHERE entity_type = 'purchase') AS n`
          );
          if (result.ok && Number(held.n) > 0) throw new Error("undefined: supplier removed while a purchase bill can still come back");
        },
      };
      return [...purchaseSteps("A", a, false), ...purchaseSteps("B", b, false), dropSupplier];
    });
  });

  it("a purchase recorded while stock tracking is off never moves stock", { timeout: 600_000 }, async () => {
    await db.query(`UPDATE tenants SET feature_overrides = '{"dynamic_stock_matrix": false}'::jsonb WHERE id = $1`, [ids.tenant]);
    try {
      await explore(async () => purchaseSteps("purchase", await newPurchase(0, "cash"), true));
    } finally {
      await db.query("UPDATE tenants SET feature_overrides = '{}'::jsonb WHERE id = $1", [ids.tenant]);
    }
  });
});

/** Runs inside a transaction that is thrown away afterwards. */
async function scratch(work: () => Promise<void>) {
  const raw = await db.connect();
  hoisted.client = serial(raw);
  try {
    await raw.query("BEGIN");
    await raw.query("SELECT set_config('app.tenant_id', $1, true)", [ids.tenant]);
    await work();
  } finally {
    await raw.query("ROLLBACK");
    hoisted.client = null;
    raw.release();
  }
}

const customerNow = async () => {
  const [c] = await q("SELECT current_due, credit_balance FROM customers WHERE id = $1", [ids.customer]);
  const { loadPartyLedger } = await import("@/lib/ledger/party-ledger");
  const ledger = await loadPartyLedger(hoisted.client!, ids.tenant, "customer", ids.customer);
  return { due: Number(c.current_due), credit: Number(c.credit_balance), ledger: ledger!.closingBalance + 0 };
};

describe.skipIf(!enabled).sequential("older data and return bills", () => {
  it("restores bills that an older version moved to Trash", async () => {
    await scratch(async () => {
      const { deleteInvoiceAction, deletePurchaseOrderAction } = await import("@/actions/bill-revisions");
      const { restoreTrashItemAction } = await import("@/actions/trash");
      const { recordPurchaseAction } = await import("@/actions/inventory");
      const bill = await makeBill([{ v: "v1", qty: 2 }], { customer: true, paid: 400 });
      await recordPurchaseAction({
        branchId: ids.branch,
        supplierId: ids.supplier,
        purchaseType: "finished_goods",
        paidAmount: 500,
        itcCgst: 0,
        itcSgst: 0,
        itcIgst: 0,
        items: [{ variant_id: ids.v2, item_description: "Shoe 8", qty: 4, unit_cost: 300, gst_rate: 5, line_total: 1200 }],
      });
      const [purchase] = await q("SELECT id FROM purchase_orders");
      await deleteInvoiceAction(bill);
      await deletePurchaseOrderAction(purchase.id);
      // What a delete used to save: no rows, and for purchases no note of the stock.
      await q("UPDATE trash_items SET snapshot = snapshot - 'rows'");
      await q("UPDATE trash_items SET snapshot = snapshot - 'stock_removed' WHERE entity_type = 'purchase'");
      for (const item of await q("SELECT id FROM trash_items")) await restoreTrashItemAction(item.id);
      expect(await invoiceRow(bill)).toMatchObject({ status: "partial" });
      expect(await brokenRules()).toEqual([]);
    });
  });

  it("never voids or deletes a return bill, or the bill it came from", async () => {
    await scratch(async () => {
      const id = await makeBill([{ v: "v1", qty: 2 }]);
      const steps = billSteps("bill", id, ["return"]);
      await steps[0].run();
      const [note] = await q("SELECT id FROM invoices WHERE parent_invoice_id = $1", [id]);
      const { cancelInvoiceAction } = await import("@/actions/billing");
      const { deleteInvoiceAction } = await import("@/actions/bill-revisions");
      for (const target of [id, note.id]) {
        await expect(cancelInvoiceAction(target, "x")).rejects.toThrow(/return|credit note/i);
        await expect(deleteInvoiceAction(target)).rejects.toThrow(/return|credit note/i);
      }
      expect(await brokenRules()).toEqual([]);
    });
  });

  it("restores a deleted expense", async () => {
    await scratch(async () => {
      const billing = await import("@/actions/billing");
      const { restoreTrashItemAction } = await import("@/actions/trash");
      await billing.recordExpenseAction({
        branchId: ids.branch,
        category: "Tea",
        amount: 40,
        mode: "cash",
        expenseDate: "2026-01-10",
      });
      const [expense] = await q("SELECT id FROM expenses");
      await billing.deleteExpenseAction(expense.id);
      const item = await trashRow(expense.id);
      await restoreTrashItemAction(item!.id);
      expect(await q("SELECT amount::int AS amount FROM expenses")).toEqual([{ amount: 40 }]);
    });
  });
});

// These record how the app behaves today where the right answer is the shop owner's
// choice. Change the expected numbers when that choice is made.
describe.skipIf(!enabled).sequential("open money questions (current behaviour)", () => {
  it("money received on account is not turned into credit when its bill is voided", async () => {
    await scratch(async () => {
      const id = await makeBill([{ v: "v1", qty: 2 }], { customer: true, paid: 0 });
      const { recordPartyMoneyTransactionAction } = await import("@/actions/party-ledger");
      await recordPartyMoneyTransactionAction({
        partyType: "customer",
        partyId: ids.customer,
        direction: "deduct",
        amount: 600,
        mode: "cash",
      });
      await (await import("@/actions/billing")).cancelInvoiceAction(id, "x");
      // The ledger says the shop holds ₹600 for the customer; the balances do not.
      expect(await customerNow()).toEqual({ due: 0, credit: 100, ledger: -600 });
      await makeBill([{ v: "v1", qty: 1 }], { customer: true, paid: 0 });
      // ...so the next bill asks for money the customer has already given.
      expect(await customerNow()).toEqual({ due: 500, credit: 100, ledger: -100 });
    });
  });

  it("deleting an exchange's replacement bill drops the value of the returned goods", async () => {
    await scratch(async () => {
      const sold = await makeBill([{ v: "v1", qty: 1 }], { customer: true });
      const billing = await import("@/actions/billing");
      const exchange = await billing.processReturnOrExchangeAction({
        idempotency_key: crypto.randomUUID(),
        parent_invoice_id: sold,
        subtotal: 476.19,
        taxable_amount: 476.19,
        cgst_amount: 11.9,
        sgst_amount: 11.9,
        grand_total: 500,
        return_items: [
          { variant_id: ids.v1, product_name: "Shoe v1", qty: 1, unit_price: 500, taxable_value: 476.19, gst_rate: 5, cgst: 11.9, sgst: 11.9, line_total: 500 },
        ],
        exchange_replacement: { variant_id: ids.v2, qty: 1 },
      });
      await (await import("@/actions/bill-revisions")).deleteInvoiceAction(exchange.exchangeInvoiceId!);
      // Both pairs are back on the shelf, yet the customer holds no credit for the ₹500 paid.
      expect(await customerNow()).toEqual({ due: 0, credit: 100, ledger: -500 });
    });
  });
});

describe.skipIf(!enabled).sequential("two people pressing at the same moment", () => {
  // These commit for real, so each one makes its own bill.
  const settled = async (...work: Array<() => Promise<unknown>>) =>
    (await Promise.allSettled(work.map((run) => run()))).filter((r) => r.status === "fulfilled").length;

  it("delete, void and restore each take effect only once", { timeout: 60_000 }, async () => {
    const billing = await import("@/actions/billing");
    const { deleteInvoiceAction } = await import("@/actions/bill-revisions");
    const { restoreTrashItemAction } = await import("@/actions/trash");

    for (let round = 0; round < 10; round++) {
      const a = await makeBill([{ v: "v1", qty: 1 }], { customer: true, paid: 0 });
      expect(await settled(() => deleteInvoiceAction(a), () => deleteInvoiceAction(a))).toBe(1);
      const item = await trashRow(a);
      expect(await settled(() => restoreTrashItemAction(item!.id), () => restoreTrashItemAction(item!.id))).toBe(1);
      expect(await settled(() => billing.cancelInvoiceAction(a, "x"), () => billing.cancelInvoiceAction(a, "x"))).toBe(1);

      const b = await makeBill([{ v: "v1", qty: 1 }], { customer: true, paid: 0 });
      await settled(() => billing.cancelInvoiceAction(b, "x"), () => deleteInvoiceAction(b));

      const c = await makeBill([{ v: "v1", qty: 1 }], { customer: true, paid: 0 });
      await settled(
        () => billing.collectCustomerDueAction({ customerId: ids.customer, invoiceId: c, amount: 500, mode: "cash" }),
        () => deleteInvoiceAction(c)
      );
      expect(await brokenRules()).toEqual([]);
    }
  });
});
