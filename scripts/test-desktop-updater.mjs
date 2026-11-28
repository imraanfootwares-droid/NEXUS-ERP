import crypto from "crypto";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { DesktopAutoUpdater, signUpdateManifest } = require("../desktop/updater.cjs");

function assert(cond, msg) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`  PASS: ${msg}`);
}

async function main() {
  const { publicKey: pubPem, privateKey: privPem } = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const { privateKey: attackerPrivPem } = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const fakeExeContent = Buffer.concat([Buffer.from("MZ-FAKE-NEXUS-INSTALLER-V1.2.0-"), crypto.randomBytes(65536)]);
  const validSha512 = crypto.createHash("sha512").update(fakeExeContent).digest("hex");

  let mode = "valid_new"; // valid_new | same_ver | older_ver | forged_sig | corrupt_exe | drop_mid_download | mandatory | signed_rollback | unsigned_rollback
  const server = http.createServer((req, res) => {
    if (req.url === "/v1/updates/latest.json") {
      const version =
        mode === "same_ver"
          ? "1.0.0"
          : mode === "older_ver"
          ? "0.9.5"
          : mode === "signed_rollback" || mode === "unsigned_rollback"
          ? "1.0.0"
          : "1.2.0";
      const manifest = {
        version,
        filename: `NexusERP-Setup-${version}.exe`,
        url: `/v1/updates/download/NexusERP-Setup-${version}.exe`,
        sha512: validSha512,
        size: fakeExeContent.length,
        releaseNotes: mode === "signed_rollback" ? "[ROLLBACK] Emergency rollback to stable v1.0.0" : "Added automatic updates & Tier 1 stock",
        mandatory: mode === "mandatory" || mode === "signed_rollback",
        allowRollback: mode === "signed_rollback",
        publishedAt: new Date().toISOString(),
      };
      const signed = signUpdateManifest(manifest, mode === "forged_sig" ? attackerPrivPem : privPem);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(signed));
      return;
    }

    if (req.url?.startsWith("/v1/updates/download/")) {
      if (mode === "corrupt_exe") {
        const corrupted = Buffer.from(fakeExeContent);
        corrupted[100] ^= 0xff;
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": corrupted.length });
        res.end(corrupted);
        return;
      }
      if (mode === "drop_mid_download") {
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": fakeExeContent.length });
        res.write(fakeExeContent.subarray(0, 8192));
        // Abruptly kill socket mid-download (simulates Wi-Fi drop)
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": fakeExeContent.length });
      res.end(fakeExeContent);
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const feedBaseUrl = `http://127.0.0.1:${port}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-updater-test-"));

  try {
    console.log("\n=== TESTING AUTOMATIC REMOTE IN-APP UPDATER (ALL 9 EDGE CASES) ===");

    // 1. Forged Ed25519 signature MUST be rejected immediately
    mode = "forged_sig";
    const u1 = new DesktopAutoUpdater({ currentVersion: "1.0.0", dataDir: tmpDir, publicKeyPem: pubPem, feedBaseUrl });
    const s1 = await u1.checkForUpdates({ silent: false, autoDownload: true });
    assert(s1.status === "error" && s1.error.includes("signature"), "1. Forged Ed25519 manifest signature REJECTED");

    // 2. Same version & older version MUST report up_to_date (never downgrade or loop)
    mode = "same_ver";
    const s2 = await u1.checkForUpdates({ silent: false, autoDownload: true });
    assert(s2.status === "up_to_date", "2a. Same version (1.0.0 -> 1.0.0) reports up_to_date");

    mode = "older_ver";
    const s2b = await u1.checkForUpdates({ silent: false, autoDownload: true });
    assert(s2b.status === "up_to_date", "2b. Older version (1.0.0 -> 0.9.5) never downgrades");

    // 3. Corrupted / bit-flipped .exe (SHA-512 mismatch) -> file DELETED, install REFUSED
    mode = "corrupt_exe";
    const s3 = await u1.checkForUpdates({ silent: false, autoDownload: true });
    assert(
      s3.status === "error" && s3.error.includes("SHA-512") && !s3.downloadedInstallerPath,
      "3. Corrupted .exe rejected by SHA-512 check and discarded"
    );
    const leftFiles3 = fs.existsSync(path.join(tmpDir, "updates")) ? fs.readdirSync(path.join(tmpDir, "updates")) : [];
    assert(leftFiles3.length === 0, "   Verified corrupted binary was deleted from disk");

    // 4. Mid-download Wi-Fi disconnect -> cleans up .tmp partial file safely
    mode = "drop_mid_download";
    const s4 = await u1.checkForUpdates({ silent: false, autoDownload: true });
    assert(s4.status === "error", `4. Mid-download disconnect handled gracefully (${s4.error})`);
    const leftFiles4 = fs.existsSync(path.join(tmpDir, "updates")) ? fs.readdirSync(path.join(tmpDir, "updates")) : [];
    assert(leftFiles4.length === 0, "   Verified partial .tmp file was cleaned up");

    // 5. Offline / unreachable update server -> fails silently in background without crashing
    const uOffline = new DesktopAutoUpdater({
      currentVersion: "1.0.0",
      dataDir: tmpDir,
      publicKeyPem: pubPem,
      feedBaseUrl: "http://127.0.0.1:1",
    });
    const s5Silent = await uOffline.checkForUpdates({ silent: true, autoDownload: true });
    assert(s5Silent.status === "idle", "5. Offline silent check fails quietly without annoying user");

    // 6. Valid Ed25519-signed remote update (1.0.0 -> 1.2.0) downloads, verifies SHA-512, tracks progress -> ready!
    mode = "valid_new";
    const progressEvents = [];
    let backupRanBeforeInstall = false;
    const uValid = new DesktopAutoUpdater({
      currentVersion: "1.0.0",
      dataDir: tmpDir,
      publicKeyPem: pubPem,
      feedBaseUrl,
      onStateChange: (st) => {
        if (st.status === "downloading") progressEvents.push(st.progressPct);
      },
      beforeInstallHook: async () => {
        backupRanBeforeInstall = true;
      },
    });
    const s6 = await uValid.checkForUpdates({ silent: false, autoDownload: true });
    assert(
      s6.status === "ready" && s6.availableVersion === "1.2.0" && s6.progressPct === 100 && fs.existsSync(s6.downloadedInstallerPath),
      `6. Valid signed v1.2.0 downloaded & SHA-512 verified (${progressEvents.length} progress ticks)`
    );

    // 7. Re-checking uses cached SHA-512 verified installer (zero re-download)
    const s7 = await uValid.checkForUpdates({ silent: false, autoDownload: true });
    assert(s7.status === "ready" && s7.progressPct === 100, "7. Cached verified installer reused cleanly on re-check");

    // 8. Pre-update encrypted backup hook + dry-run install verified
    const instRes = await uValid.installDownloadedUpdate({ dryRun: true });
    assert(instRes.ok && backupRanBeforeInstall === true, "8. Pre-update backup hook ran BEFORE installer launch");

    // 9. Post-download on-disk tampering caught before executing installer + mandatory flag propagation
    fs.writeFileSync(s6.downloadedInstallerPath, "TAMPERED-ON-DISK-BEFORE-INSTALL");
    const tamperedInst = await uValid.installDownloadedUpdate({ dryRun: true });
    assert(!tamperedInst.ok && !fs.existsSync(s6.downloadedInstallerPath), "9a. On-disk tampering caught & deleted before launch");

    mode = "mandatory";
    const s9b = await uValid.checkForUpdates({ silent: false, autoDownload: true });
    assert(s9b.status === "ready" && s9b.mandatory === true, "9b. Mandatory remote security update flag propagated cleanly");

    // 10. Unauthorized downgrade (1.2.0 -> 1.0.0 with allowRollback: false) MUST be refused
    const uOn120 = new DesktopAutoUpdater({
      currentVersion: "1.2.0",
      dataDir: tmpDir,
      publicKeyPem: pubPem,
      feedBaseUrl,
      beforeInstallHook: async () => { backupRanBeforeInstall = true; },
    });
    mode = "unsigned_rollback";
    const s10a = await uOn120.checkForUpdates({ silent: false, autoDownload: true });
    assert(s10a.status === "up_to_date", "10. Unauthorized downgrade (allowRollback=false) blocked");

    // 11. Authorized Super Admin Signed Emergency Rollback (1.2.0 -> 1.0.0 with allowRollback: true)
    mode = "signed_rollback";
    backupRanBeforeInstall = false;
    const s11 = await uOn120.checkForUpdates({ silent: false, autoDownload: true });
    assert(
      s11.status === "ready" && s11.availableVersion === "1.0.0" && s11.isRollback === true && s11.mandatory === true,
      "11a. Super Admin signed emergency rollback (v1.2.0 -> v1.0.0) accepted & SHA-512 verified"
    );
    const rbInst = await uOn120.installDownloadedUpdate({ dryRun: true });
    assert(rbInst.ok && backupRanBeforeInstall === true, "11b. Pre-rollback encrypted backup ran before rollback install");

    console.log("\n=== ALL 11 AUTOMATIC REMOTE UPDATER & ROLLBACK EDGE CASES PASSED 100%! ===\n");
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("UPDATER TEST FAILED:", err);
  process.exit(1);
});
