/**
 * Signs the live website in to the database as the restricted role nexus_app
 * (steps 1, 3 and 4 of docs/SWITCH_TO_NEXUS_APP.md), or puts the owner back.
 * Run it yourself, on the PC that has .env.local and the signed-in `cf` tool.
 *
 *   npm run db:app-role              switch to nexus_app
 *   npm run db:app-role -- --undo    go back to the database owner
 *
 * The new password is made here, is never shown, and is not saved on this PC. Running
 * the switch again changes it, and the website may show errors for under a minute.
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import dotenv from "dotenv";
import pg from "pg";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "https://app.erp-nexus.workers.dev";
const WORKER = "app";
const APP_ROLE = "nexus_app";
const SECRET = "DATABASE_URL";

/** A mistake or refusal that has already been explained in plain words. */
export class Stop extends Error {}

const isLocal = (host) => host === "127.0.0.1" || host === "localhost";

/** The website uses Neon's pooled address: the same host with "-pooler" on its first part. */
export function pooledUrl(url) {
  const u = new URL(url);
  if (!isLocal(u.hostname)) {
    const [first, ...rest] = u.hostname.split(".");
    u.hostname = [first.endsWith("-pooler") ? first : `${first}-pooler`, ...rest].join(".");
    u.search = "?sslmode=require";
  }
  return u.toString();
}

export function appRoleUrl(ownerUrl, password) {
  const u = new URL(pooledUrl(ownerUrl));
  u.username = APP_ROLE;
  u.password = encodeURIComponent(password);
  return u.toString();
}

/** 40 characters with every kind the database may insist on, all safe inside an address. */
export function makePassword() {
  const kinds = ["abcdefghijkmnpqrstuvwxyz", "ABCDEFGHJKLMNPQRSTUVWXYZ", "23456789", "-_"];
  const all = kinds.join("");
  const pick = (set) => set[crypto.randomInt(set.length)];
  const chars = [...kinds.map(pick), ...Array.from({ length: 36 }, () => pick(all))];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

async function withClient(url, work) {
  const u = new URL(url);
  const client = new pg.Client({
    host: u.hostname,
    port: Number(u.port || 5432),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.slice(1),
    ssl: isLocal(u.hostname) ? false : { rejectUnauthorized: true },
    connectionTimeoutMillis: 20_000,
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Step 1 of the guide: refuses unless switching is safe. */
export async function checkRoles(ownerUrl) {
  await withClient(ownerUrl, async (db) => {
    const one = async (sql, params) => (await db.query(sql, params)).rows;
    const owners = await one(
      `SELECT DISTINCT r.rolname, r.rolbypassrls FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
       WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef`
    );
    if (!owners.length || owners.some((o) => !o.rolbypassrls)) {
      throw new Stop("A database function owner does not bypass row security, so nobody could sign in after a switch.");
    }
    const [role] = await one("SELECT rolcanlogin, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", [APP_ROLE]);
    if (!role || !role.rolcanlogin || role.rolsuper || role.rolbypassrls) {
      throw new Stop(`The role ${APP_ROLE} is missing or does not have the safe settings.`);
    }
    const member = await one("SELECT 1 FROM pg_auth_members WHERE member = to_regrole($1)", [APP_ROLE]);
    if (member.length) throw new Stop(`${APP_ROLE} belongs to another role, which could give it extra rights.`);
    const applied = await one("SELECT 1 FROM public.schema_migrations WHERE filename = '0032_app_role_access.sql'");
    if (!applied.length) throw new Stop("Database change 0032 is not applied yet. Run `npm run deploy` first.");
  });
}

/** Signs in as the new role and compares what one business sees with what the owner sees. */
export async function checkAppRole(ownerUrl, appUrl) {
  const expected = await withClient(ownerUrl, async (db) => {
    const [tenant] = (
      await db.query(
        `SELECT t.id,
           (SELECT COUNT(*)::int FROM public.invoices WHERE tenant_id = t.id) AS bills,
           (SELECT COUNT(*)::int FROM public.trash_items WHERE tenant_id = t.id) AS trash
         FROM public.tenants t ORDER BY (SELECT COUNT(*) FROM public.invoices WHERE tenant_id = t.id) DESC LIMIT 1`
      )
    ).rows;
    const [all] = (await db.query("SELECT COUNT(*)::int AS tenants FROM public.tenants")).rows;
    return { tenant, tenants: all.tenants };
  });

  await withClient(appUrl, async (db) => {
    const one = async (sql, params) => (await db.query(sql, params)).rows[0];
    const context = (tenantId, admin) =>
      db.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.is_platform_admin', $2, true)", [tenantId, admin]);
    if ((await one("SELECT current_user AS u")).u !== APP_ROLE) throw new Stop("The new sign-in is not the restricted role.");
    await db.query("BEGIN TRANSACTION READ ONLY");
    try {
      // The sign-in lookup every login starts with.
      await db.query("SELECT * FROM public.auth_find_user($1, NULL)", ["switch-check@invalid.example"]);
      await context("", "true");
      if ((await one("SELECT COUNT(*)::int AS n FROM public.tenants")).n !== expected.tenants) {
        throw new Stop("The Super Admin view does not show every business under the new role.");
      }
      if (expected.tenant) {
        await context(expected.tenant.id, "false");
        const seen = await one(
          `SELECT (SELECT COUNT(*)::int FROM public.tenants) AS tenants,
                  (SELECT COUNT(*)::int FROM public.invoices) AS bills,
                  (SELECT COUNT(*)::int FROM public.trash_items) AS trash`
        );
        if (seen.tenants !== 1 || seen.bills !== expected.tenant.bills || seen.trash !== expected.tenant.trash) {
          throw new Stop("A business does not see exactly its own records under the new role.");
        }
      }
    } finally {
      await db.query("ROLLBACK");
    }
  });
}

/** Pages that need the database, without signing in or changing anything. */
export async function checkSite(site, { attempts = 3, pause = 4000, fetcher = fetch } = {}) {
  const probes = [
    { name: "shop catalogue", path: "/api/public/catalogue/switch-check-none", want: 404 },
    { name: "shop page", path: "/s/switch-check-none", want: 404 },
    {
      name: "sign-in",
      path: "/api/auth",
      want: 401,
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ identifier: "switch-check@invalid.example", password: "not-a-real-password" }),
      },
    },
  ];
  const failed = [];
  for (const probe of probes) {
    const seen = [];
    for (let i = 0; i < attempts && !seen.includes(probe.want); i++) {
      if (i) await new Promise((resolve) => setTimeout(resolve, pause));
      try {
        seen.push((await fetcher(`${site}${probe.path}`, { redirect: "manual", ...probe.init })).status);
      } catch {
        seen.push("no answer");
      }
    }
    if (!seen.includes(probe.want)) failed.push(`${probe.name}: expected ${probe.want}, got ${seen.join(", ")}`);
  }
  return failed;
}

/**
 * The whole switch (or undo). Everything that touches the outside world is passed in,
 * so it can be rehearsed against a throwaway database.
 */
export async function run({ ownerUrl, undo, confirm, setSecret, siteCheck, settle = 20_000, log = console.log }) {
  const ownerPooled = pooledUrl(ownerUrl);
  const wait = () => new Promise((resolve) => setTimeout(resolve, settle));
  const goBack = async (why) => {
    log(`${why}\nPutting the owner sign-in back...`);
    await setSecret(ownerPooled);
    await wait();
    const still = await siteCheck();
    throw new Stop(
      still.length
        ? `The owner sign-in was put back, but these checks still fail. Look at the site now:\n  ${still.join("\n  ")}`
        : "The website is back on the owner sign-in and passes its checks."
    );
  };

  log("Checking the owner sign-in (the way back)...");
  await withClient(ownerPooled, (db) => db.query("SELECT 1"));

  if (undo) {
    if (!(await confirm("UNDO", "The live website will sign in as the database owner again."))) throw new Stop("Nothing changed.");
    await setSecret(ownerPooled);
    await wait();
    const failed = await siteCheck();
    if (failed.length) throw new Stop(`The owner sign-in was put back, but these checks fail:\n  ${failed.join("\n  ")}`);
    log("Done. The website signs in as the database owner again.");
    return;
  }

  log("Checking the database roles...");
  await checkRoles(ownerUrl);
  log("Checking the website before changing anything...");
  const before = await siteCheck();
  if (before.length) throw new Stop(`The website already fails these checks, so nothing was changed:\n  ${before.join("\n  ")}`);
  if (!(await confirm("SWITCH", `The live website will sign in to the database as ${APP_ROLE}.`))) throw new Stop("Nothing changed.");

  const password = makePassword();
  log(`Giving ${APP_ROLE} a new password...`);
  // The password holds only letters, digits, "-" and "_", so it is safe inside quotes.
  await withClient(ownerUrl, (db) => db.query(`ALTER ROLE ${APP_ROLE} WITH PASSWORD '${password}'`));

  log("Trying the new sign-in...");
  const appUrl = appRoleUrl(ownerUrl, password);
  let problem;
  for (let i = 0; i < 5; i++) {
    try {
      await checkAppRole(ownerUrl, appUrl);
      problem = null;
      break;
    } catch (err) {
      problem = err;
      if (err instanceof Stop) break;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
  // On a second run the website is already using the old password, so any failure from
  // here on must leave it on a sign-in that works.
  if (problem) await goBack(`The new sign-in failed: ${problem.message}`);

  log("Updating the Cloudflare secret...");
  try {
    await setSecret(appUrl);
  } catch (err) {
    await goBack(`Cloudflare did not confirm the new secret: ${err.message}`);
  }
  await wait();
  const failed = await siteCheck();
  if (failed.length) await goBack(`The website failed after the switch:\n  ${failed.join("\n  ")}`);

  const connected = await withClient(ownerUrl, async (db) =>
    (await db.query("SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE usename = $1", [APP_ROLE])).rows[0].n
  );
  log(
    [
      `Done. The website passes its checks signed in as ${APP_ROLE}.`,
      connected ? `The database shows ${connected} connection(s) from ${APP_ROLE}.` : `No ${APP_ROLE} connection is open this second, which can be normal.`,
      "Now sign in to a shop and check Home, All Bills, Stock and Trash.",
      "To go back:  npm run db:app-role -- --undo",
    ].join("\n")
  );
}

/** Stores the address as the Worker's secret, through a private file that is removed at once. */
function setWorkerSecret(url) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-secret-"));
  const file = path.join(dir, "secret.json");
  try {
    fs.writeFileSync(file, JSON.stringify({ [SECRET]: { name: SECRET, type: "secret_text", text: url } }), { mode: 0o600 });
    const result = spawnSync(
      process.execPath,
      [path.join(ROOT, "node_modules/cf/bin/cf"), "workers", "secrets", "bulk-edit", "--worker", WORKER, "--secrets", `@${file}`],
      { cwd: ROOT, encoding: "utf8", windowsHide: true, timeout: 120_000 }
    );
    if (result.status !== 0) {
      // Never repeat the address back, whatever the tool printed.
      const said = `${result.stderr || ""}${result.stdout || ""}`.split(url).join("[hidden]").replace(/postgres(ql)?:\/\/\S+/g, "[hidden]");
      throw new Error(said.trim().slice(-600) || "the cf tool failed");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const file = path.join(ROOT, ".env.local");
  const env = fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  const ownerUrl = env.DATABASE_URL_MIGRATE || env.DATABASE_URL_UNPOOLED;
  if (!ownerUrl) throw new Stop(".env.local needs DATABASE_URL_UNPOOLED (the database owner's direct address).");
  const confirm = async (word, effect) => {
    const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log(`\n${effect}\nDatabase: ${new URL(ownerUrl).hostname}\nWebsite:  ${SITE}`);
    const typed = await ask.question(`Type ${word} and press Enter to continue: `);
    ask.close();
    return typed.trim() === word;
  };
  await run({
    ownerUrl,
    undo: process.argv.includes("--undo"),
    confirm,
    setSecret: async (url) => setWorkerSecret(url),
    siteCheck: () => checkSite(SITE),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`\n${err instanceof Stop ? err.message : `Stopped: ${err.message}`}`);
    process.exit(1);
  });
}
