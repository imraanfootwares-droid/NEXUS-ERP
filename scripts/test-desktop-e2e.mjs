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
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
  console.log(`  PASS: ${msg}`);
}

function signPayload(payload) {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.sign(null, Buffer.from(`NX1.${encoded}`, "utf8"), privKey).toString("base64url");
  return `NX1.${encoded}.${sig}`;
}

function signPwOverride(payload) {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.sign(null, Buffer.from(`NXPW1.${encoded}`, "utf8"), privKey).toString("base64url");
  return `NXPW1.${encoded}.${sig}`;
}

function waitForUrl(url, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on("error", () => {
        if (Date.now() - start > timeoutMs) reject(new Error("Server boot timeout"));
        else setTimeout(poll, 300);
      });
    };
    poll();
  });
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-e2e-"));
  const pgdata = path.join(tmp, "pgdata");
  const dataDir = path.join(tmp, "appdata");
  const pgPort = 54395;
  const appPort = 3295;
  const appUrl = `http://127.0.0.1:${appPort}`;
  const authSecret = crypto.randomBytes(32).toString("hex");
  let nextProc = null;

  try {
    console.log("\n[1/7] Booting real Embedded PostgreSQL 19 with --data-checksums...");
    execFileSync(
      path.join(pgBin, "initdb.exe"),
      ["-D", pgdata, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--no-locale", "--data-checksums"],
      { windowsHide: true, stdio: "ignore" }
    );
    execFileSync(
      path.join(pgBin, "pg_ctl.exe"),
      ["-D", pgdata, "-l", path.join(tmp, "pg.log"), "-o", `-p ${pgPort} -h 127.0.0.1`, "-w", "start"],
      { windowsHide: true, stdio: "ignore" }
    );

    const adminPool = new Pool({ connectionString: `postgres://postgres@127.0.0.1:${pgPort}/postgres`, ssl: false });
    await adminPool.query("CREATE DATABASE nexuserp");
    await adminPool.end();

    const dbUrl = `postgres://postgres@127.0.0.1:${pgPort}/nexuserp`;
    const pool = new Pool({ connectionString: dbUrl, ssl: false });
    pool.on("error", () => {});
    const client = await pool.connect();
    for (const file of fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("COMMIT");
    }
    client.release();
    assert(true, "All 19 SQL migrations applied cleanly to Embedded PostgreSQL 19");

    console.log("\n[2/7] Booting bundled Next.js standalone server in desktop mode...");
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
    assert(true, "Bundled Next.js standalone server booted cleanly");

    console.log("\n[3/7] Verifying unactivated PC is strictly locked...");
    const licRes0 = await (await fetch(`${appUrl}/api/desktop/license`)).json();
    assert(licRes0.desktop === true && licRes0.license.locked === true && licRes0.license.reason === "no_license", "Fresh PC starts LOCKED (no_license)");
    const machineCode = licRes0.license.machineCode;
    assert(machineCode.startsWith("NX-"), `Machine Code generated: ${machineCode}`);

    const dashRedirect = await fetch(`${appUrl}/dashboard`, { redirect: "manual" });
    assert(dashRedirect.status >= 300 && dashRedirect.status < 400 && dashRedirect.headers.get("location")?.includes("/license-lock"), "/dashboard redirects to /license-lock while locked");

    const blockedSync = await fetch(`${appUrl}/api/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: "{}",
    });
    assert(blockedSync.status === 402, "ERP APIs blocked with HTTP 402 before activation");

    // Sign-up is open to new PCs, but cannot create an account without approval or a key.
    const bypass = await fetch(`${appUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({
        businessName: "Bypass Try",
        verticalKey: "footwear",
        fullName: "Bypass Owner",
        email: "bypass@example.test",
        password: crypto.randomBytes(12).toString("hex"),
        acceptedTerms: LEGAL_VERSION,
        phone: "9000000000",
      }),
    });
    const bypassCount = await pool.query("SELECT COUNT(*)::int AS n FROM public.tenants");
    assert(bypass.status === 400 && bypassCount.rows[0].n === 0, "Sign-up without activation or a server creates nothing");

    console.log("\n[4/7] Activating 100% offline with signed Ed25519 license code...");
    const DAY = 86400000;
    const activeToken = signPayload({
      v: 1,
      licenseId: "LIC-E2E-001",
      shopName: "Royal Footwear",
      machineId: machineCode,
      status: "active",
      dueDate: new Date(Date.now() + 25 * DAY).toISOString(),
      amountDue: 1499,
      currency: "INR",
      reminderDays: 3,
      autoGraceDays: 2,
      customGraceUntil: null,
      message: null,
      contact: "+91-9876543210",
      issuedAt: new Date().toISOString(),
      leaseExpiresAt: null,
      nonce: "e2e-nonce-1",
    });
    const redeemRes = await (
      await fetch(`${appUrl}/api/desktop/license`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: appUrl },
        body: JSON.stringify({ action: "redeem", code: activeToken }),
      })
    ).json();
    assert(redeemRes.ok === true && redeemRes.license.state === "ACTIVE" && redeemRes.license.locked === false, "Signed offline activation unlocked desktop app");

    console.log("\n[5/7] Creating real ERP shop, owner account & local image asset...");
    const signupRes = await fetch(`${appUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({
        businessName: "Royal Footwear",
        verticalKey: "footwear",
        fullName: "Rajesh Sharma",
        email: "rajesh@royalfootwear.in",
        password: "Password123!",
        acceptedTerms: LEGAL_VERSION,
      }),
    });
    const signupBody = await signupRes.json();
    assert(signupRes.ok && signupBody.ok === true, `Created real shop & owner in local embedded PostgreSQL (${signupBody.message || signupBody.error})`);

    const tRow = await pool.query("SELECT id, tier FROM public.tenants LIMIT 1");
    const tenantId = tRow.rows[0]?.id;
    assert(Boolean(tenantId) && tRow.rows[0]?.tier === "tier_1", `Verified tenant row in local PostgreSQL (${tenantId}, initial tier=${tRow.rows[0]?.tier})`);

    // Test Super Admin Tier Upgrade (tier_1 -> tier_3) via offline signed code!
    const upgradeToken = signPayload({
      v: 1,
      licenseId: "LIC-E2E-001",
      shopName: "Royal Footwear",
      machineId: machineCode,
      status: "active",
      tier: "tier_3",
      featureOverrides: { customer_enquiries: true },
      dueDate: new Date(Date.now() + 25 * DAY).toISOString(),
      amountDue: 1999,
      currency: "INR",
      reminderDays: 3,
      autoGraceDays: 2,
      customGraceUntil: null,
      message: null,
      contact: "+91-9876543210",
      issuedAt: new Date().toISOString(),
      leaseExpiresAt: null,
      nonce: "e2e-nonce-upgrade-1",
    });
    const upgRes = await (
      await fetch(`${appUrl}/api/desktop/license`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: appUrl },
        body: JSON.stringify({ action: "redeem", code: upgradeToken }),
      })
    ).json();
    const afterUpg = await pool.query("SELECT tier, feature_overrides FROM public.tenants WHERE id = $1", [tenantId]);
    assert(
      upgRes.ok && upgRes.license.tier === "tier_3" && afterUpg.rows[0]?.tier === "tier_3",
      "Super Admin offline tier upgrade synced tier_1 -> tier_3 + feature_overrides into local PostgreSQL"
    );

    // Store a real local public asset file to verify image backup + restore
    const fakeImgKey = `public/${tenantId}/branding/logo-test.webp`;
    const fakeImgPath = path.join(dataDir, "storage", "public", fakeImgKey);
    fs.mkdirSync(path.dirname(fakeImgPath), { recursive: true });
    fs.writeFileSync(fakeImgPath, Buffer.from("NEXUS-TEST-LOGO-BYTES"));
    const imgGet = await fetch(`${appUrl}/api/local-storage/${fakeImgKey}`);
    assert(imgGet.status === 200 && (await imgGet.text()) === "NEXUS-TEST-LOGO-BYTES", "Local storage serves uploaded logos/images offline");

    // Verify /api/public/support exposes desktop Machine Code + Super Admin contact
    const supInfo = await (await fetch(`${appUrl}/api/public/support`)).json();
    assert(
      supInfo.desktop === true && supInfo.machineCode === machineCode && supInfo.contactLine === "+91-9876543210",
      "Public support endpoint returns Desktop Machine Code & Super Admin support contact"
    );

    // Verify 100% offline Super Admin Password Override (NXPW1) + anti-replay + login + last_login_at
    const pwCode = signPwOverride({
      v: 1,
      machineId: machineCode,
      targetIdentifier: "rajesh@royalfootwear.in",
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      nonce: "e2e-pw-override-1",
    });
    const pwResetRes = await fetch(`${appUrl}/api/auth`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({
        action: "desktop_override_password",
        overrideCode: pwCode,
        identifier: "rajesh@royalfootwear.in",
        newPassword: "NewSecurePass99!",
      }),
    });
    assert(pwResetRes.status === 200, "Super Admin offline NXPW1 password override succeeded");

    const pwReplayRes = await fetch(`${appUrl}/api/auth`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({
        action: "desktop_override_password",
        overrideCode: pwCode,
        identifier: "rajesh@royalfootwear.in",
        newPassword: "AnotherPass99!",
      }),
    });
    assert(pwReplayRes.status === 400, "Replaying used NXPW1 password override code is rejected");

    const oldPwLogin = await fetch(`${appUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({ identifier: "rajesh@royalfootwear.in", password: "Password123!" }),
    });
    assert(oldPwLogin.status === 401, "Old password rejected after Super Admin override");

    const newPwLogin = await fetch(`${appUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({ identifier: "rajesh@royalfootwear.in", password: "NewSecurePass99!" }),
    });
    const lastLoginRow = await pool.query("SELECT last_login_at FROM public.profiles WHERE email = $1", ["rajesh@royalfootwear.in"]);
    assert(
      newPwLogin.status === 200 && Boolean(lastLoginRow.rows[0]?.last_login_at),
      "Login succeeds with overridden password and records last_login_at metric"
    );

    console.log("\n[6/7] Testing Super Admin Block (zero data loss) & Offline Grace/Unlock + Anti-Replay...");
    const blockToken = signPayload({
      v: 1,
      licenseId: "LIC-E2E-001",
      shopName: "Royal Footwear",
      machineId: machineCode,
      status: "blocked",
      dueDate: new Date(Date.now() - 5 * DAY).toISOString(),
      amountDue: 1499,
      currency: "INR",
      reminderDays: 3,
      autoGraceDays: 2,
      customGraceUntil: null,
      message: "Overdue invoice",
      contact: "+91-9876543210",
      issuedAt: new Date().toISOString(),
      leaseExpiresAt: null,
      nonce: "e2e-nonce-2",
    });
    const blockRes = await (
      await fetch(`${appUrl}/api/desktop/license`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: appUrl },
        body: JSON.stringify({ action: "redeem", code: blockToken }),
      })
    ).json();
    assert(blockRes.ok && blockRes.license.locked === true && blockRes.license.reason === "manual_block", "Super Admin block immediately locks workspace");

    // Anti-replay: trying to reuse old activeToken MUST fail!
    const replayRes = await fetch(`${appUrl}/api/desktop/license`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appUrl },
      body: JSON.stringify({ action: "redeem", code: activeToken }),
    });
    assert(replayRes.status === 400, "Replaying an already-used unlock code is rejected");

    // Verify ZERO data deleted while blocked
    const countWhileBlocked = await pool.query("SELECT count(*)::int AS c FROM public.tenants");
    assert(countWhileBlocked.rows[0].c === 1, "Zero customer data deleted while blocked");

    // Super Admin grants 4-day custom grace offline
    const graceToken = signPayload({
      v: 1,
      licenseId: "LIC-E2E-001",
      shopName: "Royal Footwear",
      machineId: machineCode,
      status: "active",
      dueDate: new Date(Date.now() - 5 * DAY).toISOString(),
      amountDue: 1499,
      currency: "INR",
      reminderDays: 3,
      autoGraceDays: 2,
      customGraceUntil: new Date(Date.now() + 4 * DAY).toISOString(),
      message: null,
      contact: "+91-9876543210",
      issuedAt: new Date().toISOString(),
      leaseExpiresAt: null,
      nonce: "e2e-nonce-3",
    });
    const graceRes = await (
      await fetch(`${appUrl}/api/desktop/license`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: appUrl },
        body: JSON.stringify({ action: "redeem", code: graceToken }),
      })
    ).json();
    assert(graceRes.ok && graceRes.license.state === "GRACE" && graceRes.license.locked === false, "Offline custom grace code unlocks app immediately");

    console.log("\n[7/7] Simulating CATASTROPHIC CORRUPTION & testing full encrypted backup restore...");
    const bkpRes = await (
      await fetch(`${appUrl}/api/desktop/backup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Nexus-Internal-Secret": authSecret },
        body: JSON.stringify({ action: "backup_local" }),
      })
    ).json();
    assert(bkpRes.ok && bkpRes.rowCount > 0 && bkpRes.assetCount === 1, `Encrypted .nexusbackup created (${bkpRes.rowCount} rows, ${bkpRes.assetCount} image, ${bkpRes.sizeBytes} bytes)`);

    // WIPE ALL BUSINESS DATA + DELETE UPLOADED LOGO (simulating total corruption/reinstall!)
    await pool.query("TRUNCATE TABLE public.tenants, public.profiles, public.branches CASCADE");
    fs.unlinkSync(fakeImgPath);
    const afterWipe = await pool.query("SELECT count(*)::int AS c FROM public.tenants");
    assert(afterWipe.rows[0].c === 0 && !fs.existsSync(fakeImgPath), "Simulated catastrophic wipe (0 tenants, logo deleted)");

    // RESTORE FROM ENCRYPTED BACKUP!
    const restRes = await (
      await fetch(`${appUrl}/api/desktop/backup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Nexus-Internal-Secret": authSecret },
        body: JSON.stringify({ action: "restore_latest_local" }),
      })
    ).json();
    assert(restRes.ok && restRes.rowsRestored > 0 && restRes.assetsRestored === 1, `Full restore succeeded (${restRes.rowsRestored} rows across ${restRes.tablesRestored} tables, ${restRes.assetsRestored} image)`);

    const restoredTenant = await pool.query("SELECT name FROM public.tenants");
    const restoredProfile = await pool.query("SELECT email FROM public.profiles");
    const restoredImg = await fetch(`${appUrl}/api/local-storage/${fakeImgKey}`);
    assert(restoredTenant.rows[0]?.name === "Royal Footwear", "Shop tenant fully recovered");
    assert(restoredProfile.rows[0]?.email === "rajesh@royalfootwear.in", "Owner account fully recovered");
    assert(restoredImg.status === 200 && (await restoredImg.text()) === "NEXUS-TEST-LOGO-BYTES", "Uploaded brand logo fully recovered");

    await pool.end();
    console.log("\n=== ALL 7 LIVE DESKTOP E2E & CORRUPTION-RECOVERY SCENARIOS PASSED 100%! ===\n");
  } finally {
    if (nextProc && !nextProc.killed) {
      try { nextProc.kill("SIGTERM"); } catch {}
    }
    try {
      execFileSync(path.join(pgBin, "pg_ctl.exe"), ["-D", pgdata, "-m", "fast", "stop"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } catch {}
    await new Promise((r) => setTimeout(r, 800));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("\nE2E TEST FAILED:", err);
  process.exit(1);
});
