const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { spawn, execFileSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const { Pool } = require("pg");
const { DesktopAutoUpdater } = require("./updater.cjs");
const { sendBill } = require("./whatsapp.cjs");

let mainWindow = null;
let splashWindow = null;
let nextProcess = null;
let backupInterval = null;
let licenseInterval = null;
let updateInterval = null;
let updater = null;
let pgDataDir = null;
let pgBinDir = null;
let activeAppUrl = null;
let activeAuthSecret = null;
let isQuitting = false;

// Single-instance lock so two copies never fight over the local Postgres data folder
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

app.on("second-instance", () => {
  if (isQuitting && !mainWindow) {
    void dialog.showMessageBox({
      type: "info",
      title: "Nexus ERP",
      message: "Nexus ERP is saving a safety backup and will close shortly. Open it again after a minute.",
    });
    return;
  }
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

function getResourcePath(...segments) {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, ...segments);
  }
  const devMap = {
    standalone: path.resolve(__dirname, "..", ".next", "standalone"),
    migrations: path.resolve(__dirname, "..", "db", "migrations"),
    postgres: path.resolve(__dirname, "node_modules", "@embedded-postgres", "windows-x64", "native"),
  };
  if (segments.length === 1 && devMap[segments[0]]) return devMap[segments[0]];
  return path.join(__dirname, ...segments);
}

/** Crash-safe atomic file write (write temp -> fsync -> rename). */
function atomicWriteText(filePath, text) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}`;
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeSync(fd, Buffer.from(text, "utf8"));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
}

function getFreePort(preferred) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", () => {
      const srv2 = net.createServer();
      srv2.unref();
      srv2.on("error", reject);
      srv2.listen(0, "127.0.0.1", () => {
        const port = srv2.address().port;
        srv2.close(() => resolve(port));
      });
    });
    srv.listen(preferred, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function ensureRuntimeSecret(dataDir) {
  const secretPath = path.join(dataDir, "runtime-secret.dat");
  if (fs.existsSync(secretPath)) {
    const val = fs.readFileSync(secretPath, "utf8").trim();
    if (val.length >= 32) return val;
  }
  const secret = crypto.randomBytes(48).toString("hex");
  atomicWriteText(secretPath, secret);
  return secret;
}

function readBundledPublicKey() {
  const candidates = [
    path.join(__dirname, "license-public.pem"),
    path.resolve(__dirname, "..", ".license-keys", "public.pem"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return fs.readFileSync(p, "utf8").trim();
  }
  return process.env.NEXUS_LICENSE_PUBLIC_KEY || "";
}

function readBundledConfig() {
  const p = path.join(__dirname, "update-config.json");
  if (!fs.existsSync(p)) return {};
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return {};
  }
}

/** Where this app looks for a newer version: a signed file on the Nexus ERP website. */
function readUpdateFeed() {
  const explicit = String(process.env.NEXUS_UPDATE_URL || readBundledConfig().updateUrl || "").trim();
  if (explicit) return explicit;
  const cloud = readCloudUrl().replace(/\/+$/, "");
  return cloud ? `${cloud}/updates/latest.json` : "";
}

/** Update releases are signed with their own key, separate from the licence key. */
function readUpdatePublicKey() {
  const p = path.join(__dirname, "update-public.pem");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").trim() : "";
}

/** The Nexus ERP web app, where the Super Admin approves and manages this shop. */
function readCloudUrl() {
  return String(process.env.NEXUS_CLOUD_URL || readBundledConfig().cloudUrl || "").trim();
}

/** Appends crash-proof durability settings to postgresql.conf on fresh clusters. */
function hardenPostgresConfig(pgdata) {
  const confPath = path.join(pgdata, "postgresql.conf");
  if (!fs.existsSync(confPath)) return;
  const current = fs.readFileSync(confPath, "utf8");
  if (current.includes("# NEXUS_CORRUPT_PROOF")) return;
  const addition = [
    "",
    "# NEXUS_CORRUPT_PROOF",
    "fsync = on",
    "synchronous_commit = on",
    "full_page_writes = on",
    "wal_level = replica",
    "checkpoint_timeout = 5min",
    "max_connections = 30",
    "",
  ].join("\n");
  fs.appendFileSync(confPath, addition, "utf8");
}

function initFreshCluster(initdbExe, pgdata) {
  fs.mkdirSync(pgdata, { recursive: true });
  // --data-checksums detects silent disk corruption immediately; stdio: "ignore" prevents Windows pipe hang
  execFileSync(
    initdbExe,
    ["-D", pgdata, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--no-locale", "--data-checksums"],
    { windowsHide: true, stdio: "ignore" }
  );
  hardenPostgresConfig(pgdata);
}

/**
 * Starts embedded PostgreSQL. If the existing cluster is corrupted (e.g. disk fault),
 * automatically quarantines it to `pgdata.corrupt.<ts>`, initializes a fresh cluster,
 * and signals `recoveredFromCorruption = true` so the newest valid backup is auto-restored!
 */
async function startEmbeddedPostgres(dataDir) {
  const nativeRoot = getResourcePath("postgres");
  pgBinDir = path.join(nativeRoot, "bin");
  pgDataDir = path.join(dataDir, "pgdata");
  const pgLog = path.join(dataDir, "postgres.log");

  const initdbExe = path.join(pgBinDir, "initdb.exe");
  const pgCtlExe = path.join(pgBinDir, "pg_ctl.exe");
  if (!fs.existsSync(pgCtlExe)) {
    throw new Error(`Embedded PostgreSQL binary not found at ${pgCtlExe}`);
  }

  let recoveredFromCorruption = false;

  if (!fs.existsSync(path.join(pgDataDir, "PG_VERSION"))) {
    initFreshCluster(initdbExe, pgDataDir);
  } else {
    hardenPostgresConfig(pgDataDir);
    const pidFile = path.join(pgDataDir, "postmaster.pid");
    if (fs.existsSync(pidFile)) {
      try {
        execFileSync(pgCtlExe, ["-D", pgDataDir, "status"], { windowsHide: true, stdio: "ignore" });
        execFileSync(pgCtlExe, ["-D", pgDataDir, "-m", "fast", "stop"], { windowsHide: true, stdio: "ignore" });
      } catch {
        try { fs.unlinkSync(pidFile); } catch {}
      }
    }
  }

  let pgPort = await getFreePort(54329);

  // CRITICAL on Windows: stdio MUST be "ignore" so execFileSync doesn't hang waiting on postgres.exe's inherited pipes
  const startCluster = () =>
    execFileSync(
      pgCtlExe,
      ["-D", pgDataDir, "-l", pgLog, "-o", `-p ${pgPort} -h 127.0.0.1`, "-w", "start"],
      { windowsHide: true, stdio: "ignore" }
    );

  // A database that is still closing after an update or a crash can refuse to start for a
  // few seconds. It is tried again before anything is treated as damaged.
  let started = false;
  for (let attempt = 1; attempt <= 4 && !started; attempt++) {
    try {
      startCluster();
      started = true;
    } catch {
      if (attempt === 4) break;
      await new Promise((resolve) => setTimeout(resolve, attempt * 3000));
      const pidFile = path.join(pgDataDir, "postmaster.pid");
      try {
        execFileSync(pgCtlExe, ["-D", pgDataDir, "status"], { windowsHide: true, stdio: "ignore" });
        execFileSync(pgCtlExe, ["-D", pgDataDir, "-m", "fast", "stop"], { windowsHide: true, stdio: "ignore" });
      } catch {
        try { fs.unlinkSync(pidFile); } catch {}
      }
      pgPort = await getFreePort(54329);
    }
  }

  if (!started) {
    // Still failing: keep the old data aside untouched and start a fresh database, which the
    // newest backup then fills. The shop's data folder is never deleted.
    const quarantine = path.join(dataDir, `pgdata.corrupt.${Date.now()}`);
    try {
      fs.renameSync(pgDataDir, quarantine);
    } catch (err) {
      throw new Error(
        `The shop's database could not be opened, and its folder could not be moved aside safely ` +
          `(${err instanceof Error ? err.message : String(err)}). Nothing was deleted. Restart the PC and open ` +
          `Nexus ERP again. If it still fails, contact support with the file ${pgLog}.`
      );
    }
    initFreshCluster(initdbExe, pgDataDir);
    execFileSync(
      pgCtlExe,
      ["-D", pgDataDir, "-l", pgLog, "-o", `-p ${pgPort} -h 127.0.0.1`, "-w", "start"],
      { windowsHide: true, stdio: "ignore" }
    );
    recoveredFromCorruption = true;
  }

  const adminUrl = `postgres://postgres@127.0.0.1:${pgPort}/postgres`;
  const adminPool = new Pool({ connectionString: adminUrl, ssl: false });
  try {
    const exists = await adminPool.query("SELECT 1 FROM pg_database WHERE datname = 'nexuserp'");
    if (exists.rowCount === 0) {
      await adminPool.query("CREATE DATABASE nexuserp");
    }
  } finally {
    await adminPool.end();
  }

  const dbUrl = `postgres://postgres@127.0.0.1:${pgPort}/nexuserp`;
  await applyMigrations(dbUrl);
  await markShopAsWindowsApp(dbUrl);
  return { dbUrl, recoveredFromCorruption };
}

async function applyMigrations(databaseUrl) {
  const migrationsDir = getResourcePath("migrations");
  if (!fs.existsSync(migrationsDir)) return;

  const pool = new Pool({ connectionString: databaseUrl, ssl: false });
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        filename TEXT PRIMARY KEY,
        checksum_sha256 TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      const existing = await client.query(
        "SELECT 1 FROM public.schema_migrations WHERE filename = $1",
        [file]
      );
      if (existing.rowCount > 0) continue;

      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      const checksum = crypto.createHash("sha256").update(sql).digest("hex");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (filename, checksum_sha256) VALUES ($1, $2)",
          [file, checksum]
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${err.message}`);
      }
    }
  } finally {
    client.release();
    await pool.end();
  }
}

/**
 * Shops set up before version 1.6.0 were saved as web app shops. The web app's yearly
 * bill limit would then stop billing on this PC, so the shop here is always a Windows app shop.
 */
async function markShopAsWindowsApp(databaseUrl) {
  const pool = new Pool({ connectionString: databaseUrl, ssl: false });
  try {
    await pool.query("UPDATE public.tenants SET app_channel = 'desktop' WHERE app_channel <> 'desktop'");
  } finally {
    await pool.end();
  }
}

function waitForServer(url, timeoutMs = 45000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on("error", () => {
        if (Date.now() - start > timeoutMs) {
          reject(new Error("Timed out waiting for local Nexus ERP server."));
        } else {
          setTimeout(poll, 350);
        }
      });
    };
    poll();
  });
}

/** Sends an authenticated internal POST to the local Next.js desktop server. */
function postInternalApi(appUrl, authSecret, pathname, body, timeoutMs = 25000) {
  return new Promise((resolve) => {
    const u = new URL(`${appUrl}${pathname}`);
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
          "X-Nexus-Internal-Secret": authSecret,
        },
        timeout: timeoutMs,
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode, body: null });
          }
        });
      }
    );
    req.on("error", () => resolve({ status: 0, body: null }));
    req.on("timeout", () => {
      req.destroy();
      resolve({ status: 0, body: null });
    });
    req.write(payload);
    req.end();
  });
}

// A large shop's backup or restore takes minutes; cutting it off would lose it.
function triggerInternalBackupApi(appUrl, authSecret, action, timeoutMs = 30 * 60 * 1000) {
  return postInternalApi(appUrl, authSecret, "/api/desktop/backup", { action }, timeoutMs);
}

/**
 * Picks up the Super Admin's latest decision (approval, plan, renewal, block)
 * and moves the window to or from the lock screen when it changes.
 */
async function checkLicense() {
  if (!activeAppUrl || !activeAuthSecret || isQuitting) return;
  const res = await postInternalApi(activeAppUrl, activeAuthSecret, "/api/desktop/license", { action: "sync" });
  const license = res.body && res.body.license;
  if (!license || !mainWindow || mainWindow.isDestroyed()) return;
  const current = mainWindow.webContents.getURL();
  const onLockScreen = current.includes("/license-lock");
  if (license.locked && license.reason !== "no_license" && !onLockScreen) {
    mainWindow.loadURL(`${activeAppUrl}/license-lock`);
  } else if (!license.locked && onLockScreen) {
    mainWindow.loadURL(`${activeAppUrl}/start`);
  }
}

async function startNextServer(dataDir, databaseUrl) {
  const standaloneDir = getResourcePath("standalone");
  const serverJs = path.join(standaloneDir, "server.js");
  if (!fs.existsSync(serverJs)) {
    throw new Error(`Bundled Next.js standalone server not found at ${serverJs}`);
  }

  const port = await getFreePort(3210);
  const authSecret = ensureRuntimeSecret(dataDir);
  const publicKey = readBundledPublicKey();
  const appUrl = `http://127.0.0.1:${port}`;
  activeAppUrl = appUrl;
  activeAuthSecret = authSecret;

  nextProcess = spawn(process.execPath, [serverJs], {
    cwd: standaloneDir,
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      NODE_ENV: "production",
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
      DEPLOYMENT_TARGET: "desktop",
      NEXT_PUBLIC_APP_DOMAIN: `127.0.0.1:${port}`,
      NEXT_PUBLIC_APP_URL: appUrl,
      DATABASE_URL: databaseUrl,
      AUTH_SECRET: authSecret,
      NEXUS_DATA_DIR: dataDir,
      NEXUS_LICENSE_PUBLIC_KEY: publicKey,
      NEXUS_LICENSE_SERVER_URL:
        process.env.NEXUS_LICENSE_SERVER_URL || String(readBundledConfig().licenseServerUrl || ""),
      NEXUS_CLOUD_URL: readCloudUrl(),
      NEXUS_APP_VERSION: app.getVersion(),
      NEXUS_PDF_WORKER: path.join(standaloneDir, "pdf-worker.mjs"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const logFile = path.join(dataDir, "server.log");
  try {
    // One older log is kept, so the log can never fill the drive.
    if (fs.statSync(logFile).size > 10 * 1024 * 1024) fs.renameSync(logFile, `${logFile}.old`);
  } catch {
    // no log yet
  }
  const logStream = fs.createWriteStream(logFile, { flags: "a" });
  nextProcess.stdout.pipe(logStream);
  nextProcess.stderr.pipe(logStream);

  // Production resilience watchdog: auto-restart Next.js server if it ever exits unexpectedly
  let restartCount = 0;
  nextProcess.on("exit", (code) => {
    if (isQuitting || code === 0) return;
    restartCount++;
    fs.appendFileSync(
      path.join(dataDir, "server.log"),
      `\n[${new Date().toISOString()}] Next.js exited unexpectedly (code ${code}). Restart attempt ${restartCount}/3.\n`
    );
    if (restartCount <= 3) {
      setTimeout(async () => {
        try {
          const restarted = await startNextServer(dataDir, databaseUrl);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.loadURL(`${restarted.appUrl}/start`);
          }
        } catch {
          // handled on next user launch
        }
      }, 1500);
    }
  });

  await waitForServer(`${appUrl}/api/desktop/license`);
  return { appUrl, authSecret };
}

function stopChildren() {
  if (backupInterval) {
    clearInterval(backupInterval);
    backupInterval = null;
  }
  if (licenseInterval) {
    clearInterval(licenseInterval);
    licenseInterval = null;
  }
  if (updateInterval) {
    clearInterval(updateInterval);
    updateInterval = null;
  }
  if (nextProcess && !nextProcess.killed) {
    try { nextProcess.kill("SIGTERM"); } catch {}
    nextProcess = null;
  }
  if (pgBinDir && pgDataDir) {
    const pgCtlExe = path.join(pgBinDir, "pg_ctl.exe");
    if (fs.existsSync(pgCtlExe)) {
      try {
        execFileSync(pgCtlExe, ["-D", pgDataDir, "-m", "fast", "stop"], {
          windowsHide: true,
          timeout: 10000,
          stdio: "ignore",
        });
      } catch {
        // ignore if already stopped
      }
    }
    pgDataDir = null;
  }
}

function createSplash() {
  splashWindow = new BrowserWindow({
    width: 400,
    height: 260,
    frame: false,
    resizable: false,
    transparent: false,
    center: true,
    show: true,
    backgroundColor: "#09090b",
    icon: path.join(__dirname, "icon.png"),
  });
  splashWindow.loadFile(path.join(__dirname, "splash.html"));
}

function createMainWindow(startUrl) {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    title: "Nexus ERP",
    icon: path.join(__dirname, "icon.png"),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      devTools: !app.isPackaged,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://127.0.0.1")) return { action: "allow" };
    shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.once("ready-to-show", () => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
      splashWindow = null;
    }
    mainWindow.maximize();
    mainWindow.show();
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.loadURL(startUrl);
}

// Groups the taskbar button under the Nexus ERP shortcut and its icon.
app.setAppUserModelId("com.nexuserp.desktop");

app.whenReady().then(async () => {
  if (process.platform === "win32") {
    const major = Number.parseInt(os.release().split(".")[0] || "0", 10);
    if (Number.isFinite(major) && major > 0 && major < 10) {
      dialog.showErrorBox(
        "Windows 10 or 11 (64-bit) Required",
        "Nexus ERP Desktop requires Windows 10 or Windows 11 (64-bit).\n\n" +
          "Windows 7, 8, and 8.1 are not supported for the offline desktop engine. " +
          "Please upgrade to Windows 10/11 (64-bit) or open Nexus ERP in a browser via Cloud / shop LAN."
      );
      app.quit();
      return;
    }
    if (process.arch !== "x64" && process.arch !== "arm64") {
      dialog.showErrorBox(
        "64-bit Windows Required",
        "Nexus ERP Desktop requires a 64-bit (x64) edition of Windows 10 or Windows 11."
      );
      app.quit();
      return;
    }
  }

  createSplash();
  // NEXUS_DESKTOP_DATA_DIR lets support and automated tests use a separate data folder.
  const dataDir = process.env.NEXUS_DESKTOP_DATA_DIR || path.join(app.getPath("appData"), "NexusERP");
  fs.mkdirSync(dataDir, { recursive: true });

  try {
    const { dbUrl, recoveredFromCorruption } = await startEmbeddedPostgres(dataDir);
    const { appUrl, authSecret } = await startNextServer(dataDir, dbUrl);

    // "/start" opens the landing page on a new PC, otherwise sign-in or the dashboard.
    let startUrl = `${appUrl}/start`;
    if (recoveredFromCorruption) {
      // Auto-heal from the newest valid local encrypted backup, or open recovery wizard
      const healed = await triggerInternalBackupApi(appUrl, authSecret, "restore_latest_local");
      if (!healed.body || !healed.body.ok) {
        startUrl = `${appUrl}/desktop-recovery?corrupted=1`;
      }
    }

    // Background corrupt-proof auto-backup every 6 hours (local + cloud base if online)
    backupInterval = setInterval(() => {
      void triggerInternalBackupApi(appUrl, authSecret, "backup_cloud");
    }, 6 * 60 * 60 * 1000);

    // Automatic updater: only releases signed with the update key are installed.
    const updateFeedUrl = readUpdateFeed();

    updater = new DesktopAutoUpdater({
      currentVersion: app.getVersion(),
      dataDir,
      publicKeyPem: readUpdatePublicKey(),
      feedBaseUrl: updateFeedUrl,
      execPath: process.execPath,
      onStateChange: (state) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("updater:state", state);
        }
      },
      beforeInstallHook: async () => {
        // Take a fresh encrypted local backup before updating program files.
        // A large shop may need minutes; if it fails, nothing is changed.
        if (activeAppUrl && activeAuthSecret) {
          const backup = await triggerInternalBackupApi(activeAppUrl, activeAuthSecret, "backup_local");
          if (!backup.body || !backup.body.ok) {
            throw new Error("The safety backup could not be saved, so the update was not installed. Try again.");
          }
        }
        isQuitting = true;
        stopChildren();
      },
    });

    // Settings → "Open folder": shows where the shop's data lives on this PC.
    ipcMain.handle("app:open-data-folder", async () => ({ ok: (await shell.openPath(dataDir)) === "" }));
    // Settings → Backups → "Choose folder": where an extra copy of every backup goes.
    ipcMain.handle("app:choose-backup-folder", async (event) => {
      if (!event.senderFrame || !event.senderFrame.url.startsWith(`${activeAppUrl}/`)) return { ok: false };
      const res = await dialog.showOpenDialog(mainWindow ?? undefined, {
        title: "Choose where to keep a copy of every backup",
        buttonLabel: "Use this folder",
        properties: ["openDirectory", "createDirectory"],
      });
      if (res.canceled || res.filePaths.length === 0) return { ok: false, canceled: true };
      return { ok: true, folder: res.filePaths[0] };
    });
    ipcMain.handle("app:open-folder", async (event, folder) => {
      if (!event.senderFrame || !event.senderFrame.url.startsWith(`${activeAppUrl}/`)) return { ok: false };
      // Folders only: opening a file would run it.
      if (typeof folder !== "string" || !path.isAbsolute(folder) || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
        return { ok: false };
      }
      return { ok: (await shell.openPath(folder)) === "" };
    });
    // "Send bill": the PDF goes on the clipboard and the customer's chat opens.
    ipcMain.handle("whatsapp:send-bill", async (event, bill) => {
      if (!event.senderFrame || !event.senderFrame.url.startsWith(`${activeAppUrl}/`)) return { ok: false };
      try {
        return await sendBill(bill, {
          folder: path.join(dataDir, "shared-bills"),
          hasApp: Boolean(app.getApplicationNameForProtocol("whatsapp://")),
          openExternal: (url) => shell.openExternal(url),
          showFile: (file) => shell.showItemInFolder(file),
        });
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    ipcMain.handle("updater:get-state", () => updater.getState());
    ipcMain.handle("updater:check", () => updater.checkForUpdates({ silent: false, autoDownload: true }));
    ipcMain.handle("updater:download", () => updater.downloadUpdate());
    ipcMain.handle("updater:install", async () => {
      const res = await updater.installDownloadedUpdate();
      if (res.ok) {
        setTimeout(() => app.quit(), 250);
      }
      return res;
    });

    // Silently check for remote updates 15s after boot and every 4 hours while running
    if (updateFeedUrl) {
      setTimeout(() => void updater.checkForUpdates({ silent: true, autoDownload: true }), 15000);
      updateInterval = setInterval(
        () => void updater.checkForUpdates({ silent: true, autoDownload: true }),
        4 * 60 * 60 * 1000
      );
    }

    createMainWindow(startUrl);

    setTimeout(() => void checkLicense(), 3000);
    licenseInterval = setInterval(() => void checkLicense(), 30 * 60 * 1000);
  } catch (err) {
    if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
    dialog.showErrorBox(
      "Nexus ERP Startup Error",
      `Could not start Nexus ERP local services:\n\n${err instanceof Error ? err.message : String(err)}`
    );
    stopChildren();
    app.quit();
  }
});

app.on("window-all-closed", async () => {
  if (!isQuitting) {
    isQuitting = true;
    // Save a fresh verified local backup before clean shutdown (non-blocking if DB empty)
    if (activeAppUrl && activeAuthSecret) {
      await triggerInternalBackupApi(activeAppUrl, activeAuthSecret, "backup_local").catch(() => undefined);
    }
    stopChildren();
    app.quit();
  }
});

app.on("before-quit", () => {
  stopChildren();
});
