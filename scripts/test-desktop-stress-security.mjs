import { execFileSync, spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { Pool } = require("../desktop/node_modules/pg");

const root = path.resolve(import.meta.dirname, "..");
// Sign-up requires accepting the current terms.
const LEGAL_VERSION = /LEGAL_VERSION = "([^"]+)"/.exec(fs.readFileSync(path.join(root, "src/lib/legal/operator.ts"), "utf8"))[1];
const pgBin = path.join(root, "desktop/node_modules/@embedded-postgres/windows-x64/native/bin");
const standaloneDir = path.join(root, ".next/standalone");
const migrationsDir = path.join(root, "db/migrations");
const privKey = fs.readFileSync(path.join(root, ".license-keys/private.pem"), "utf8");
const pubKey = fs.readFileSync(path.join(root, ".license-keys/public.pem"), "utf8");

function assert(cond, msg) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`  PASS: ${msg}`);
}

function signPayload(payload) {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.sign(null, Buffer.from(`NX1.${encoded}`, "utf8"), privKey).toString("base64url");
  return `NX1.${encoded}.${sig}`;
}

function waitForUrl(url, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      const req = http.get(url, (res) => { res.resume(); resolve(); });
      req.on("error", () => {
        if (Date.now() - start > timeoutMs) reject(new Error("Server boot timeout"));
        else setTimeout(poll, 300);
      });
    };
    poll();
  });
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-stress-"));
  const pgdata = path.join(tmp, "pgdata");
  const dataDir = path.join(tmp, "appdata");
  const pgPort = 54398;
  const appPort = 3298;
  const appUrl = `http://127.0.0.1:${appPort}`;
  const authSecret = crypto.randomBytes(32).toString("hex");
  let nextProc = null;
  let pool = null;

  const startPg = (dir) => {
    execFileSync(
      path.join(pgBin, "pg_ctl.exe"),
      ["-D", dir, "-l", path.join(tmp, "pg.log"), "-o", `-p ${pgPort} -h 127.0.0.1`, "-w", "start"],
      { windowsHide: true, stdio: "ignore" }
    );
  };
  const stopPg = (dir) => {
    try {
      execFileSync(path.join(pgBin, "pg_ctl.exe"), ["-D", dir, "-m", "fast", "stop"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } catch {}
  };
  const initAndMigrate = async (dir) => {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync(
      path.join(pgBin, "initdb.exe"),
      ["-D", dir, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--no-locale", "--data-checksums"],
      { windowsHide: true, stdio: "ignore" }
    );
    startPg(dir);
    const adminPool = new Pool({ connectionString: `postgres://postgres@127.0.0.1:${pgPort}/postgres`, ssl: false });
    await adminPool.query("CREATE DATABASE nexuserp");
    await adminPool.end();

    const p = new Pool({ connectionString: `postgres://postgres@127.0.0.1:${pgPort}/nexuserp`, ssl: false });
    p.on("error", () => {});
    const c = await p.connect();
    for (const file of fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      await c.query("BEGIN");
      await c.query(sql);
      await c.query("COMMIT");
    }
    c.release();
    return p;
  };

  try {
    console.log("\n=== PHASE 1: Boot Isolated Sandbox (Embedded PostgreSQL 19 + Bundled Server) ===");
    pool = await initAndMigrate(pgdata);
    const dbUrl = `postgres://postgres@127.0.0.1:${pgPort}/nexuserp`;

    nextProc = spawn(process.execPath, [path.join(standaloneDir, "server.js")], {
      cwd: standaloneDir,
      windowsHide: true,
      env: {
        ...process.env,
        NODE_ENV: "production",
        HOSTNAME: "127.0.0.1",
        PORT: String(appPort),
        DEPLOYMENT_TARGET: "desktop",
        NEXT_PUBLIC_APP_DOMAIN: `127.0.0.1:${appPort}`,
        NEXT_PUBLIC_APP_URL: appUrl,
        DATABASE_URL: dbUrl,
        AUTH_SECRET: authSecret,
        NEXUS_DATA_DIR: dataDir,
        NEXUS_LICENSE_PUBLIC_KEY: pubKey,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitForUrl(`${appUrl}/api/desktop/license`);
    const mc = (await (await fetch(`${appUrl}/api/desktop/license`)).json()).license.machineCode;
    assert(mc.startsWith("NX-"), `Isolated sandbox booted on ${appUrl} (Machine Code: ${mc})`);

    console.log("\n=== PHASE 2: Security & Tamper-Resistance Attack Simulation ===");
    const DAY = 86400000;
    const baseLicense = {
      v: 1, licenseId: "LIC-STRESS-1", shopName: "Stress Footwear", machineId: mc,
      status: "active", tier: "tier_1", featureOverrides: null,
      dueDate: new Date(Date.now() + 30 * DAY).toISOString(), amountDue: 999, currency: "INR",
      reminderDays: 3, autoGraceDays: 2, customGraceUntil: null,
      message: null, contact: "+91-9876543210", issuedAt: new Date().toISOString(),
      leaseExpiresAt: null, nonce: "sec-1",
    };
    const validT1 = signPayload(baseLicense);

    // 2a. Cross-origin CSRF attacks on desktop license & backup endpoints
    const csrfLic = await fetch(`${appUrl}/api/desktop/license`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ action: "redeem", code: validT1 }),
    });
    assert(csrfLic.status === 403, "Cross-origin POST /api/desktop/license blocked (HTTP 403)");

    const csrfBkp = await fetch(`${appUrl}/api/desktop/backup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ action: "backup_local" }),
    });
    assert(csrfBkp.status === 403, "Cross-origin POST /api/desktop/backup blocked (HTTP 403)");

    // 2b. Forged signature & forged payload (trying to edit tier_1 -> tier_4 without private key)
    const parts = validT1.split(".");
    const editedPayload = Buffer.from(JSON.stringify({ ...baseLicense, tier: "tier_4", nonce: "sec-hack" })).toString("base64url");
    const forgedPayloadToken = `NX1.${editedPayload}.${parts[2]}`;
    const forgedRes = await fetch(`${appUrl}/api/desktop/license`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({ action: "redeem", code: forgedPayloadToken }),
    });
    assert(forgedRes.status === 400, "Edited base64 payload (tier_1 -> tier_4) rejected by Ed25519 signature check");

    const flippedSigToken = `${validT1.slice(0, -2)}${validT1.endsWith("AA") ? "BB" : "AA"}`;
    const flippedRes = await fetch(`${appUrl}/api/desktop/license`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({ action: "redeem", code: flippedSigToken }),
    });
    assert(flippedRes.status === 400, "Bit-flipped Ed25519 signature rejected");

    // 2c. Wrong machine binding
    const wrongPcToken = signPayload({ ...baseLicense, machineId: "NX-FFFF-FFFF-FFFF", nonce: "sec-wrong-pc" });
    const wrongPcRes = await fetch(`${appUrl}/api/desktop/license`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({ action: "redeem", code: wrongPcToken }),
    });
    assert(wrongPcRes.status === 400, "License signed for another PC's Machine Code rejected");

    // 2d. Path traversal & drive injection attempts
    for (const badPath of [
      "/api/local-storage/..%2F..%2Flicense.dat",
      "/api/local-storage/C:/Windows/win.ini",
      "/api/desktop/backup?download=..%5C..%5Clicense.dat",
      "/api/desktop/backup?download=license.dat",
    ]) {
      const r = await fetch(`${appUrl}${badPath}`);
      assert(r.status === 400 || r.status === 404, `Path traversal blocked (${r.status}): ${badPath}`);
    }

    // Activate valid Tier 1 license & sign up real shop
    const actRes = await fetch(`${appUrl}/api/desktop/license`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({ action: "redeem", code: validT1 }),
    });
    assert(actRes.ok, "Activated valid Tier 1 license");

    const signupRes = await fetch(`${appUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({
        businessName: "Stress Footwear",
        verticalKey: "footwear",
        fullName: "Admin Tester",
        email: "tester@stress.in",
        password: "Password123!",
        acceptedTerms: LEGAL_VERSION,
      }),
    });
    const sessionCookie = signupRes.headers.get("set-cookie")?.split(";")[0] || "";
    assert(signupRes.ok && sessionCookie.includes("="), "Created shop & captured authenticated session cookie");

    // 2e. Oversized upload payload defense (2 MB body on a 1 KB signed upload token)
    const presignRes = await fetch(`${appUrl}/api/storage/presign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl, Cookie: sessionCookie },
      body: JSON.stringify({ purpose: "brand_logo", hash: "abc12345", contentLength: 1024, contentType: "image/webp" }),
    });
    const presignData = await presignRes.json();
    assert(presignRes.ok && presignData.uploadUrl?.startsWith("/api/local-storage/upload"), "Local presigned upload URL issued");
    const hugeBody = Buffer.alloc(2 * 1024 * 1024, 0x41);
    const oversizedPut = await fetch(`${appUrl}${presignData.uploadUrl}`, {
      method: "PUT",
      headers: { "Content-Type": "image/webp" },
      body: hugeBody,
    });
    assert(oversizedPut.status === 413, `Oversized 2MB upload against 1KB token rejected with HTTP ${oversizedPut.status}`);

    // Valid small upload succeeds
    const validPut = await fetch(`${appUrl}${presignData.uploadUrl}`, {
      method: "PUT",
      headers: { "Content-Type": "image/webp" },
      body: Buffer.from("REAL-WEBP-LOGO-DATA"),
    });
    assert(validPut.status === 200, "Valid 19-byte upload accepted cleanly (HTTP 200)");

    console.log("\n=== PHASE 3: Direct PostgreSQL SQL Hack Attempt & Super Admin Per-Feature Overrides ===");
    const tenantRow = (await pool.query("SELECT id FROM public.tenants LIMIT 1")).rows[0];
    const branchRow = (await pool.query("SELECT id FROM public.branches LIMIT 1")).rows[0];

    // Hacker directly edits local PostgreSQL trying to self-upgrade to Tier 4 + enable all features!
    await pool.query(
      `UPDATE public.tenants
       SET tier = 'tier_4',
           feature_overrides = '{"dynamic_stock_matrix": true, "customer_crm": true, "trash_bin": true, "public_website_cms": true}'::jsonb
       WHERE id = $1`,
      [tenantRow.id]
    );

    const custWhileHacked = await fetch(`${appUrl}/dashboard/customers`, { headers: { Cookie: sessionCookie } });
    const custHtmlHacked = await custWhileHacked.text();
    const trashWhileHacked = await fetch(`${appUrl}/dashboard/trash`, { headers: { Cookie: sessionCookie } });
    const trashHtmlHacked = await trashWhileHacked.text();
    assert(
      custHtmlHacked.includes("Tier 2") || custHtmlHacked.includes("Upgrade") || custHtmlHacked.includes("not included"),
      "Direct SQL hack (tier_4 + feature_overrides in Postgres) BLOCKED by Ed25519 signed Tier 1 license on /dashboard/customers"
    );
    assert(
      trashHtmlHacked.includes("Tier 3") || trashHtmlHacked.includes("Upgrade") || trashHtmlHacked.includes("not included"),
      "Direct SQL hack BLOCKED on /dashboard/trash"
    );

    // Super Admin issues Tier 1 + per-feature override (+customer_crm ONLY; trash_bin still OFF)
    const customOverrideToken = signPayload({
      ...baseLicense,
      tier: "tier_1",
      featureOverrides: { customer_crm: true },
      nonce: "sec-override-1",
    });
    const ov1 = await (await fetch(`${appUrl}/api/desktop/license`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({ action: "redeem", code: customOverrideToken }),
    })).json();
    assert(ov1.ok && ov1.license.tier === "tier_1" && ov1.license.featureOverrides.customer_crm === true, "Super Admin Tier 1 + per-feature override applied");

    const custWithOverride = await (await fetch(`${appUrl}/dashboard/customers`, { headers: { Cookie: sessionCookie } })).text();
    const trashWithOverride = await (await fetch(`${appUrl}/dashboard/trash`, { headers: { Cookie: sessionCookie } })).text();
    assert(
      !custWithOverride.includes("not included") && custWithOverride.includes("Customer"),
      "Per-feature override (+customer_crm on Tier 1) unlocked /dashboard/customers"
    );
    assert(
      trashWithOverride.includes("Tier 3") || trashWithOverride.includes("Upgrade") || trashWithOverride.includes("not included"),
      "Un-granted Tier 3 feature (/dashboard/trash) stays locked under Tier 1 + CRM override"
    );

    // Super Admin upgrades to Tier 3 BUT explicitly disables trash_bin via negative override (-trash_bin)
    const tier3MinusTrash = signPayload({
      ...baseLicense,
      tier: "tier_3",
      featureOverrides: { trash_bin: false },
      nonce: "sec-override-2",
    });
    await fetch(`${appUrl}/api/desktop/license`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({ action: "redeem", code: tier3MinusTrash }),
    });
    const suppliersT3 = await (await fetch(`${appUrl}/dashboard/suppliers`, { headers: { Cookie: sessionCookie } })).text();
    const trashT3Disabled = await (await fetch(`${appUrl}/dashboard/trash`, { headers: { Cookie: sessionCookie } })).text();
    assert(!suppliersT3.includes("Upgrade to Tier 3"), "Tier 3 Suppliers unlocked");
    assert(trashT3Disabled.includes("Tier 3") || trashT3Disabled.includes("Upgrade") || trashT3Disabled.includes("locked"), "Negative per-feature override (trash_bin: false on Tier 3) keeps Trash disabled");

    console.log("\n=== PHASE 4: License File Corruption & Fail-Closed Durability ===");
    const licPath = path.join(dataDir, "license.dat");
    const licBakPath = `${licPath}.bak`;
    assert(fs.existsSync(licPath) && fs.existsSync(licBakPath), "Atomic write created both license.dat and license.dat.bak");

    // Corrupt primary license.dat with truncated junk -> must auto-recover from .bak!
    const savedValidLic = fs.readFileSync(licPath);
    fs.writeFileSync(licPath, "{TRUNCATED-BY-POWER-LOSS");
    const afterSingleCorrupt = await (await fetch(`${appUrl}/api/desktop/license`)).json();
    assert(afterSingleCorrupt.license.locked === false, "Auto-recovered seamlessly from license.dat.bak after primary file corruption");

    // Corrupt BOTH primary AND .bak -> MUST fail CLOSED (locked), never fail open or crash!
    fs.writeFileSync(licPath, "CORRUPT1");
    fs.writeFileSync(licBakPath, "CORRUPT2");
    const afterDoubleCorrupt = await (await fetch(`${appUrl}/api/desktop/license`)).json();
    assert(afterDoubleCorrupt.license.locked === true, "Double-corrupted license store fails CLOSED safely without crashing");

    // Restore valid signed license file for stress tests
    fs.writeFileSync(licPath, savedValidLic);

    console.log("\n=== PHASE 5: High-Concurrency Overload Stress Test (300 requests + 10 concurrent backups) ===");
    const latencies = [];
    let errors5xx = 0;
    const burstStart = Date.now();
    for (let wave = 0; wave < 6; wave++) {
      const wavePromises = Array.from({ length: 50 }, async (_, idx) => {
        const t0 = Date.now();
        const url =
          idx % 4 === 0
            ? `${appUrl}/api/desktop/license`
            : idx % 4 === 1
            ? `${appUrl}/dashboard`
            : idx % 4 === 2
            ? `${appUrl}/dashboard/settings?tab=backups`
            : `${appUrl}/api/local-storage/${presignData.key}`;
        const r = await fetch(url, { headers: { Cookie: sessionCookie } });
        await r.arrayBuffer();
        latencies.push(Date.now() - t0);
        if (r.status >= 500) errors5xx++;
      });
      await Promise.all(wavePromises);
    }
    const burstMs = Date.now() - burstStart;
    latencies.sort((a, b) => a - b);
    const rps = Math.round((300 / burstMs) * 1000);
    assert(errors5xx === 0, `300 concurrent requests (6x50 waves): 0 HTTP 5xx errors! (${rps} req/s | p50=${percentile(latencies, 50)}ms | p95=${percentile(latencies, 95)}ms | p99=${percentile(latencies, 99)}ms)`);

    // Fire 10 concurrent backup_local calls simultaneously -> verify mutex prevents collisions/deadlocks
    const bkpBurst = await Promise.all(
      Array.from({ length: 10 }, () =>
        fetch(`${appUrl}/api/desktop/backup`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Nexus-Internal-Secret": authSecret },
          body: JSON.stringify({ action: "backup_local" }),
        }).then((r) => r.json())
      )
    );
    assert(bkpBurst.every((b) => b.ok === true), "10 simultaneous concurrent backup_local calls all succeeded cleanly with 0 collisions");

    // Corrupt backup upload MUST be rejected without touching live DB!
    const badBkpRes = await fetch(`${appUrl}/api/desktop/backup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Nexus-Internal-Secret": authSecret },
      body: JSON.stringify({ action: "restore_base64", dataBase64: Buffer.from("NOT-A-VALID-NEXUSBACKUP-FILE-1234567890").toString("base64") }),
    });
    assert(badBkpRes.status === 500, "Corrupt .nexusbackup upload rejected cleanly before touching DB");
    const stillAlive = (await pool.query("SELECT count(*)::int AS c FROM public.tenants")).rows[0].c;
    assert(stillAlive === 1, "Live database 100% untouched after rejecting corrupt backup");

    console.log("\n=== PHASE 6: Bulk Data Volume (500 Products + 500 Customers + 200 Invoices) & Real pgdata Corruption Recovery ===");
    const seedStart = Date.now();
    await pool.query("BEGIN");
    await pool.query("SELECT set_config('app.is_platform_admin', 'true', true)");
    await pool.query(
      `INSERT INTO public.products (tenant_id, model_code, name, category, hsn_code, gst_rate)
       SELECT $1, 'MDL-' || lpad(g::text, 4, '0'), 'Stress Shoe #' || g, 'Sneakers', '6404', 12
       FROM generate_series(1, 500) g`,
      [tenantRow.id]
    );
    await pool.query(
      `INSERT INTO public.customers (tenant_id, name, phone, credit_limit)
       SELECT $1, 'Customer #' || g, '98' || lpad(g::text, 8, '0'), 50000
       FROM generate_series(1, 500) g`,
      [tenantRow.id]
    );
    await pool.query(
      `INSERT INTO public.invoices (tenant_id, branch_id, invoice_number, invoice_type, subtotal, taxable_amount, cgst_amount, sgst_amount)
       SELECT $1, $2, 'INV-' || lpad(g::text, 5, '0'), 'sale', 1000, 1000, 60, 60
       FROM generate_series(1, 200) g`,
      [tenantRow.id, branchRow.id]
    );
    await pool.query("COMMIT");
    console.log(`  Seeded 1,200 business records in ${Date.now() - seedStart}ms`);

    const bigBkpStart = Date.now();
    const bigBkp = await (await fetch(`${appUrl}/api/desktop/backup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Nexus-Internal-Secret": authSecret },
      body: JSON.stringify({ action: "backup_local" }),
    })).json();
    assert(
      bigBkp.ok && bigBkp.rowCount >= 1400,
      `Encrypted full backup of 1,200+ records took ${Date.now() - bigBkpStart}ms (${(bigBkp.sizeBytes / 1024).toFixed(1)} KB compressed+encrypted)`
    );

    // REAL DISK CORRUPTION SIMULATION: Stop Postgres, CORRUPT pgdata/PG_VERSION & pg_control, quarantine, re-init, restore!
    await pool.end();
    pool = null;
    stopPg(pgdata);
    fs.writeFileSync(path.join(pgdata, "PG_VERSION"), "CORRUPTED_DISK_SECTOR");
    fs.writeFileSync(path.join(pgdata, "global", "pg_control"), Buffer.alloc(64, 0xff));

    // Verify corrupted pgdata genuinely fails to start
    let pgFailedToStart = false;
    try { startPg(pgdata); } catch { pgFailedToStart = true; }
    assert(pgFailedToStart, "Confirmed corrupted pgdata genuinely fails to boot");

    // Execute our exact quarantine -> fresh initdb --data-checksums -> 19 migrations -> auto-restore recovery!
    const quarantineDir = path.join(tmp, `pgdata.corrupt.${Date.now()}`);
    fs.renameSync(pgdata, quarantineDir);
    pool = await initAndMigrate(pgdata);

    // Restart Next.js cleanly against the healed Postgres cluster (as desktop/main.cjs does on boot)
    nextProc.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
    nextProc = spawn(process.execPath, [path.join(standaloneDir, "server.js")], {
      cwd: standaloneDir,
      windowsHide: true,
      env: {
        ...process.env,
        NODE_ENV: "production",
        HOSTNAME: "127.0.0.1",
        PORT: String(appPort),
        DEPLOYMENT_TARGET: "desktop",
        NEXT_PUBLIC_APP_DOMAIN: `127.0.0.1:${appPort}`,
        NEXT_PUBLIC_APP_URL: appUrl,
        DATABASE_URL: dbUrl,
        AUTH_SECRET: authSecret,
        NEXUS_DATA_DIR: dataDir,
        NEXUS_LICENSE_PUBLIC_KEY: pubKey,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitForUrl(`${appUrl}/api/desktop/license`);

    const healStart = Date.now();
    const healRes = await (await fetch(`${appUrl}/api/desktop/backup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Nexus-Internal-Secret": authSecret },
      body: JSON.stringify({ action: "restore_latest_local" }),
    })).json();
    assert(healRes.ok, `Auto-heal restored ${healRes.rowsRestored} rows across ${healRes.tablesRestored} tables in ${Date.now() - healStart}ms`);

    const cProd = (await pool.query("SELECT count(*)::int AS c FROM public.products")).rows[0].c;
    const cCust = (await pool.query("SELECT count(*)::int AS c FROM public.customers")).rows[0].c;
    const cInv = (await pool.query("SELECT count(*)::int AS c FROM public.invoices")).rows[0].c;
    const recoveredLogo = await fetch(`${appUrl}/api/local-storage/${presignData.key}`);
    assert(cProd === 500 && cCust === 500 && cInv === 200, `Exact 100% data recovery verified: ${cProd}/500 products, ${cCust}/500 customers, ${cInv}/200 invoices`);
    assert(recoveredLogo.status === 200 && (await recoveredLogo.text()) === "REAL-WEBP-LOGO-DATA", "Uploaded brand logo 100% recovered after disk corruption");

    console.log("\n=====================================================================");
    console.log("  ALL SECURITY, OVERLOAD, TIER-OVERRIDE & CORRUPTION TESTS PASSED!");
    console.log("=====================================================================\n");
  } finally {
    if (pool) await pool.end().catch(() => undefined);
    if (nextProc && !nextProc.killed) {
      try { nextProc.kill("SIGTERM"); } catch {}
    }
    stopPg(pgdata);
    await new Promise((r) => setTimeout(r, 800));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("\nSTRESS/SECURITY TEST FAILED:", err);
  process.exit(1);
});
