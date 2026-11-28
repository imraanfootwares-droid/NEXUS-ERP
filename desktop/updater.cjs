const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const https = require("https");
const path = require("path");
const { spawn } = require("child_process");

/** Compares two semver strings (e.g. "1.2.0" > "1.1.9"). Returns 1, 0, or -1. */
function compareSemver(a, b) {
  const pa = String(a || "0.0.0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

/**
 * Signs an update manifest with Super Admin's Ed25519 private key.
 * Eliminates the need for a paid Authenticode certificate while keeping updates 100% tamper-proof.
 */
function signUpdateManifest(manifest, privateKeyPem) {
  const canonical = JSON.stringify({
    version: manifest.version,
    filename: manifest.filename,
    url: manifest.url,
    sha512: manifest.sha512,
    size: manifest.size,
    releaseNotes: manifest.releaseNotes || "",
    mandatory: Boolean(manifest.mandatory),
    allowRollback: Boolean(manifest.allowRollback),
    publishedAt: manifest.publishedAt,
  });
  const sig = crypto.sign(null, Buffer.from(canonical, "utf8"), privateKeyPem).toString("base64url");
  return { ...JSON.parse(canonical), signature: sig };
}

/** Verifies an update manifest against the bundled Super Admin Ed25519 public key. */
function verifyUpdateManifest(signedManifest, publicKeyPem) {
  if (!signedManifest || typeof signedManifest !== "object" || typeof signedManifest.signature !== "string") {
    return { ok: false, error: "Malformed update manifest." };
  }
  if (!publicKeyPem || !publicKeyPem.trim()) {
    return { ok: false, error: "Update public key not embedded in build." };
  }
  const canonical = JSON.stringify({
    version: signedManifest.version,
    filename: signedManifest.filename,
    url: signedManifest.url,
    sha512: signedManifest.sha512,
    size: signedManifest.size,
    releaseNotes: signedManifest.releaseNotes || "",
    mandatory: Boolean(signedManifest.mandatory),
    allowRollback: Boolean(signedManifest.allowRollback),
    publishedAt: signedManifest.publishedAt,
  });
  try {
    const sigBuf = Buffer.from(signedManifest.signature, "base64url");
    const ok = crypto.verify(null, Buffer.from(canonical, "utf8"), publicKeyPem, sigBuf);
    if (!ok) return { ok: false, error: "Update manifest signature is invalid or forged." };
    if (!signedManifest.version || !signedManifest.sha512 || !signedManifest.url) {
      return { ok: false, error: "Update manifest missing required fields." };
    }
    return { ok: true, manifest: signedManifest };
  } catch {
    return { ok: false, error: "Failed to verify update signature." };
  }
}

/** Updates travel over HTTPS only; plain HTTP is allowed for a test server on this PC. */
function assertSafeUrl(u) {
  const local = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
    throw new Error("Update address must start with https://.");
  }
}

function httpGetBuffer(urlStr, timeoutMs = 10000, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    assertSafeUrl(u);
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.get(urlStr, { timeout: timeoutMs }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, urlStr).toString();
        resolve(httpGetBuffer(nextUrl, timeoutMs, redirectsLeft - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks)));
      res.on("error", reject);
    });
    req.on("timeout", () => {
      req.destroy(new Error("Request timed out"));
    });
    req.on("error", reject);
  });
}

function downloadFileWithSha512(urlStr, destPath, expectedSize, onProgress, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    assertSafeUrl(u);
    const lib = u.protocol === "https:" ? https : http;
    const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
    fs.mkdirSync(path.dirname(destPath), { recursive: true });

    const cleanupTmp = () => {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
    };

    const req = lib.get(urlStr, { timeout: 60000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, urlStr).toString();
        resolve(downloadFileWithSha512(nextUrl, destPath, expectedSize, onProgress, redirectsLeft - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Download failed with HTTP ${res.statusCode}`));
        return;
      }

      const totalBytes = Number(res.headers["content-length"] || expectedSize || 0);
      const hash = crypto.createHash("sha512");
      const out = fs.createWriteStream(tmpPath);
      let received = 0;
      let aborted = false;

      const fail = (err) => {
        if (aborted) return;
        aborted = true;
        out.destroy();
        cleanupTmp();
        reject(err);
      };

      res.on("data", (chunk) => {
        received += chunk.length;
        hash.update(chunk);
        if (totalBytes > 0 && onProgress) {
          onProgress(Math.min(99, Math.round((received / totalBytes) * 100)));
        }
      });

      res.on("aborted", () => fail(new Error("Download interrupted (connection lost).")));
      res.on("error", fail);
      out.on("error", fail);

      out.on("finish", () => {
        if (aborted) return;
        if (totalBytes > 0 && received < totalBytes) {
          cleanupTmp();
          reject(new Error(`Incomplete download (${received}/${totalBytes} bytes).`));
          return;
        }
        const sha512 = hash.digest("hex");
        try {
          if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
          fs.renameSync(tmpPath, destPath);
          resolve({ filePath: destPath, sha512, bytes: received });
        } catch (err) {
          cleanupTmp();
          reject(err);
        }
      });

      res.pipe(out);
    });

    req.on("timeout", () => {
      req.destroy(new Error("Download timed out."));
    });
    req.on("error", (err) => {
      cleanupTmp();
      reject(err);
    });
  });
}

class DesktopAutoUpdater {
  constructor(opts) {
    this.currentVersion = opts.currentVersion;
    this.dataDir = opts.dataDir;
    this.publicKeyPem = opts.publicKeyPem;
    this.feedBaseUrl = (opts.feedBaseUrl || "").replace(/\/+$/, "");
    this.onStateChange = opts.onStateChange || (() => {});
    this.beforeInstallHook = opts.beforeInstallHook || (async () => {});
    this.execPath = opts.execPath || process.execPath;
    this.isChecking = false;
    this.isDownloading = false;

    this.state = {
      currentVersion: this.currentVersion,
      feedConfigured: Boolean(this.feedBaseUrl),
      status: "idle", // idle | checking | available | downloading | ready | up_to_date | error
      availableVersion: null,
      releaseNotes: "",
      mandatory: false,
      isRollback: false,
      progressPct: 0,
      downloadedInstallerPath: null,
      error: null,
      lastCheckedAt: null,
    };
    this.latestManifest = null;
  }

  getState() {
    return { ...this.state };
  }

  setState(patch) {
    this.state = { ...this.state, ...patch };
    try {
      this.onStateChange(this.getState());
    } catch {}
  }

  async checkForUpdates({ silent = false, autoDownload = true } = {}) {
    if (!this.feedBaseUrl) {
      if (!silent) {
        this.setState({
          status: "up_to_date",
          error: null,
          lastCheckedAt: new Date().toISOString(),
        });
      }
      return this.getState();
    }
    if (this.isChecking || this.isDownloading) return this.getState();
    this.isChecking = true;

    if (!silent) {
      this.setState({ status: "checking", error: null });
    }

    try {
      const manifestUrl = this.feedBaseUrl.endsWith(".json")
        ? this.feedBaseUrl
        : `${this.feedBaseUrl}/v1/updates/latest.json`;
      const rawBuf = await httpGetBuffer(manifestUrl, 10000);
      const parsed = JSON.parse(rawBuf.toString("utf8"));

      // Cryptographically verify Super Admin Ed25519 signature before trusting any update!
      const verified = verifyUpdateManifest(parsed, this.publicKeyPem);
      if (!verified.ok) {
        this.setState({
          status: "error",
          error: verified.error,
          lastCheckedAt: new Date().toISOString(),
        });
        return this.getState();
      }

      const m = verified.manifest;
      // The version becomes part of a file name, so it must look like a version.
      if (!/^\d+\.\d+\.\d+$/.test(String(m.version))) {
        this.setState({ status: "error", error: "Update version is not valid.", lastCheckedAt: new Date().toISOString() });
        return this.getState();
      }
      const cmp = compareSemver(m.version, this.currentVersion);
      // Allow downgrade ONLY when cryptographically signed by Super Admin with allowRollback: true
      const isAuthorizedRollback = cmp < 0 && Boolean(m.allowRollback);
      if (cmp === 0 || (cmp < 0 && !isAuthorizedRollback)) {
        this.latestManifest = null;
        this.setState({
          status: "up_to_date",
          availableVersion: null,
          releaseNotes: "",
          mandatory: false,
          isRollback: false,
          progressPct: 0,
          error: null,
          lastCheckedAt: new Date().toISOString(),
        });
        return this.getState();
      }

      this.latestManifest = m;

      // If this exact version is already downloaded & SHA-512 verified on disk, mark ready immediately
      const cachedPath = path.join(this.dataDir, "updates", `NexusERP-Setup-${m.version}.exe`);
      if (fs.existsSync(cachedPath)) {
        const existingHash = crypto.createHash("sha512").update(fs.readFileSync(cachedPath)).digest("hex");
        if (existingHash.toLowerCase() === String(m.sha512).toLowerCase()) {
          this.setState({
            status: "ready",
            availableVersion: m.version,
            releaseNotes: m.releaseNotes || "",
            mandatory: Boolean(m.mandatory),
            isRollback: isAuthorizedRollback,
            progressPct: 100,
            downloadedInstallerPath: cachedPath,
            error: null,
            lastCheckedAt: new Date().toISOString(),
          });
          return this.getState();
        }
        try { fs.unlinkSync(cachedPath); } catch {}
      }

      this.setState({
        status: "available",
        availableVersion: m.version,
        releaseNotes: m.releaseNotes || "",
        mandatory: Boolean(m.mandatory),
        isRollback: isAuthorizedRollback,
        progressPct: 0,
        downloadedInstallerPath: null,
        error: null,
        lastCheckedAt: new Date().toISOString(),
      });

      if (autoDownload) {
        this.isChecking = false;
        return await this.downloadUpdate();
      }

      return this.getState();
    } catch (err) {
      // No release has been published yet: this PC is up to date.
      const none = err instanceof Error && err.message === "HTTP 404";
      if (!silent) {
        this.setState({
          status: none ? "up_to_date" : "error",
          error: none ? null : err instanceof Error ? err.message : "Could not check for updates (offline).",
          lastCheckedAt: new Date().toISOString(),
        });
      }
      return this.getState();
    } finally {
      this.isChecking = false;
    }
  }

  async downloadUpdate() {
    if (!this.latestManifest || this.isDownloading) return this.getState();
    this.isDownloading = true;
    const m = this.latestManifest;
    const destPath = path.join(this.dataDir, "updates", `NexusERP-Setup-${m.version}.exe`);

    this.setState({ status: "downloading", progressPct: 1, error: null });
    try {
      const downloadUrl = new URL(m.url, this.feedBaseUrl).toString();

      const res = await downloadFileWithSha512(downloadUrl, destPath, m.size, (pct) => {
        this.setState({ status: "downloading", progressPct: pct });
      });

      // Strict SHA-512 integrity check — delete & abort on any mismatch!
      if (res.sha512.toLowerCase() !== String(m.sha512).toLowerCase()) {
        try { fs.unlinkSync(destPath); } catch {}
        this.setState({
          status: "error",
          progressPct: 0,
          downloadedInstallerPath: null,
          error: "Downloaded update failed SHA-512 integrity check and was discarded.",
        });
        return this.getState();
      }

      // Clean older downloaded installers to save disk space
      const updatesDir = path.join(this.dataDir, "updates");
      if (fs.existsSync(updatesDir)) {
        for (const f of fs.readdirSync(updatesDir)) {
          if (f.endsWith(".exe") && path.join(updatesDir, f) !== destPath) {
            try { fs.unlinkSync(path.join(updatesDir, f)); } catch {}
          }
        }
      }

      this.setState({
        status: "ready",
        progressPct: 100,
        downloadedInstallerPath: destPath,
        error: null,
      });
      return this.getState();
    } catch (err) {
      this.setState({
        status: "error",
        progressPct: 0,
        downloadedInstallerPath: null,
        error: err instanceof Error ? err.message : "Update download failed.",
      });
      return this.getState();
    } finally {
      this.isDownloading = false;
    }
  }

  /**
   * 1. Re-verifies SHA-512 on the downloaded installer
   * 2. Runs pre-update encrypted backup & cleanly stops Next.js + PostgreSQL
   * 3. Spawns detached NSIS silent installer + auto-relaunch helper
   */
  async installDownloadedUpdate({ dryRun = false } = {}) {
    const installerPath = this.state.downloadedInstallerPath;
    if (this.state.status !== "ready" || !installerPath || !fs.existsSync(installerPath) || !this.latestManifest) {
      return { ok: false, error: "No verified update is ready to install." };
    }

    const hashNow = crypto.createHash("sha512").update(fs.readFileSync(installerPath)).digest("hex");
    if (hashNow.toLowerCase() !== String(this.latestManifest.sha512).toLowerCase()) {
      try { fs.unlinkSync(installerPath); } catch {}
      this.setState({
        status: "error",
        downloadedInstallerPath: null,
        error: "Installer integrity changed before launch. Update aborted safely.",
      });
      return { ok: false, error: "SHA-512 verification failed before launch." };
    }

    // Run pre-update backup + clean Postgres/Next.js shutdown. Without a backup, do not update.
    try {
      await this.beforeInstallHook();
    } catch (err) {
      const message = err instanceof Error ? err.message : "The update could not be started.";
      return { ok: false, error: message };
    }

    if (dryRun) {
      return { ok: true, installerPath, version: this.latestManifest.version };
    }

    // Run the installer itself, silently, and let it reopen the app when it finishes.
    // (A hidden PowerShell helper used before never ran the installer.)
    const child = spawn(installerPath, ["--updated", "/S", "--force-run"], { detached: true, stdio: "ignore" });
    const started = await new Promise((resolve) => {
      child.once("spawn", () => resolve(true));
      child.once("error", () => resolve(false));
    });
    if (!started) {
      return { ok: false, error: "The installer could not be started. Close the app and open it again." };
    }
    child.unref();

    return { ok: true, installerPath, version: this.latestManifest.version };
  }
}

module.exports = {
  compareSemver,
  signUpdateManifest,
  verifyUpdateManifest,
  DesktopAutoUpdater,
};
