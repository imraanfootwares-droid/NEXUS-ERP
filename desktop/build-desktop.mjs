import { execSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";

const root = path.resolve(import.meta.dirname, "..");
const desktopDir = path.join(root, "desktop");
const standaloneDir = path.join(root, ".next", "standalone");
const DEFAULT_CLOUD_URL = "https://app.erp-nexus.workers.dev";

function run(cmd, cwd, extraEnv = {}) {
  console.log(`\n> ${cmd}`);
  execSync(cmd, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
  });
}

/** Fails the build if a private key or environment file is about to be shipped to customers. */
function assertNoSecrets(dir) {
  const found = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === ".license-keys") found.push(full);
        else if (entry.name !== "node_modules") walk(full);
        continue;
      }
      if (/^\.env(\.|$)/.test(entry.name)) found.push(full);
      else if (fs.statSync(full).size < 8 * 1024 * 1024) {
        const text = fs.readFileSync(full, "latin1");
        if (/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----\s*\\?n?[A-Za-z0-9+/]{20,}/.test(text)) found.push(full);
      }
    }
  };
  walk(dir);
  if (found.length > 0) {
    throw new Error(`Build stopped: secrets would be shipped to customers:\n  ${found.join("\n  ")}`);
  }
}

// 1. Embed the PUBLIC license key (the private key stays on your web host and your own PC).
const pubSrc = path.join(root, ".license-keys", "public.pem");
const pubDst = path.join(desktopDir, "license-public.pem");
if (fs.existsSync(pubSrc)) {
  fs.copyFileSync(pubSrc, pubDst);
  console.log("Embedded Super Admin public license key into desktop build.");
}
if (!fs.existsSync(pubDst) || !fs.readFileSync(pubDst, "utf8").includes("PUBLIC KEY")) {
  throw new Error("No public license key. Run `npm run license:keygen` before building the installer.");
}

// 1a. Updates are signed with their own key pair, made once and kept with the other keys.
const updatePrivate = path.join(root, ".license-keys", "update-private.pem");
const updatePublic = path.join(root, ".license-keys", "update-public.pem");
if (!fs.existsSync(updatePrivate)) {
  if (fs.existsSync(path.join(desktopDir, "update-public.pem"))) {
    throw new Error(
      "The private update key is missing (.license-keys/update-private.pem). Restore it from your backup: " +
        "apps already installed will refuse updates signed with a new key."
    );
  }
  const pair = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  fs.mkdirSync(path.dirname(updatePrivate), { recursive: true });
  fs.writeFileSync(updatePrivate, pair.privateKey, { mode: 0o600 });
  fs.writeFileSync(updatePublic, pair.publicKey);
  console.log("Made a new update signing key in .license-keys/. Back this folder up somewhere safe.");
}
fs.copyFileSync(updatePublic, path.join(desktopDir, "update-public.pem"));

// 1b. Embed the web app address (Super Admin) and the optional update feed.
const configPath = path.join(desktopDir, "update-config.json");
let previous = {};
try {
  previous = JSON.parse(fs.readFileSync(configPath, "utf8"));
} catch {
  // First build.
}
const cloudUrl = (process.env.NEXUS_CLOUD_URL || previous.cloudUrl || DEFAULT_CLOUD_URL).trim().replace(/\/+$/, "");
if (!/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(cloudUrl)) {
  throw new Error(`NEXUS_CLOUD_URL must start with https:// (got "${cloudUrl}").`);
}
// Empty means "<web app>/updates/latest.json", written by `npm run desktop:publish`.
const updateUrl = (process.env.NEXUS_UPDATE_URL || "").trim();
fs.writeFileSync(
  configPath,
  JSON.stringify(
    { cloudUrl, updateUrl, licenseServerUrl: (process.env.NEXUS_LICENSE_SERVER_URL || "").trim() },
    null,
    2
  ) + "\n",
  "utf8"
);
console.log(`Windows app will connect to: ${cloudUrl}`);

// 2. Build Next.js in standalone mode. Blank values stop .env.local secrets from
//    being used (or touched) while building the customer's app.
fs.rmSync(standaloneDir, { recursive: true, force: true });
run("npm run build", root, {
  BUILD_STANDALONE: "true",
  DATABASE_URL: "",
  DATABASE_URL_UNPOOLED: "",
  DATABASE_URL_MIGRATE: "",
  S3_ENDPOINT: "",
  S3_ACCESS_KEY_ID: "",
  S3_SECRET_ACCESS_KEY: "",
  NEXUS_LICENSE_PRIVATE_KEY: "",
});
for (const name of [".license-keys", "dist-desktop", "desktop", "license-server", "docs", "scripts", "src"]) {
  fs.rmSync(path.join(standaloneDir, name), { recursive: true, force: true });
}
for (const name of fs.readdirSync(standaloneDir)) {
  if (name.startsWith(".env")) fs.rmSync(path.join(standaloneDir, name), { force: true });
}
// Pre-built page cache: the app renders these pages itself, and its paths are very long.
fs.rmSync(path.join(standaloneDir, ".next", "server", "route-cache"), { recursive: true, force: true });
fs.cpSync(path.join(root, ".next", "static"), path.join(standaloneDir, ".next", "static"), { recursive: true, force: true });
fs.cpSync(path.join(root, "public"), path.join(standaloneDir, "public"), { recursive: true, force: true });
// Long PDFs are built on a second thread, so billing never waits for a download.
run(
  [
    "npx esbuild src/lib/pdf/worker-entry.ts --bundle --platform=node --format=esm --target=node22",
    "--external:@react-pdf/renderer",
    '--define:process.env.NODE_ENV=\\"production\\"',
    `--banner:js="import { createRequire } from 'module'; const require = createRequire(import.meta.url);"`,
    `--outfile="${path.join(standaloneDir, "pdf-worker.mjs")}"`,
  ].join(" "),
  root
);
assertNoSecrets(standaloneDir);

// 3. Ensure desktop dependencies + binaries (Electron & embedded Postgres) are installed & hydrated
if (!fs.existsSync(path.join(desktopDir, "node_modules", "electron"))) {
  run("npm install", desktopDir);
}
if (!fs.existsSync(path.join(desktopDir, "node_modules", "electron", "dist", "electron.exe"))) {
  run("node node_modules/electron/install.js", desktopDir);
}
if (!fs.existsSync(path.join(desktopDir, "node_modules", "@embedded-postgres", "windows-x64", "native", "bin", "pg_ctl.exe"))) {
  run("node node_modules/@embedded-postgres/windows-x64/scripts/hydrate-symlinks.js", desktopDir);
}

// 4. Package Windows .exe installer. Once the legal details are filled in
//    (src/lib/legal/operator.ts) the installer asks the shop to accept the terms.
run("npx tsx scripts/generate-legal.ts", root);
const withTerms = fs.existsSync(path.join(desktopDir, "license.txt"));
run(`npm run pack:win${withTerms ? " -- --config.nsis.license=license.txt" : ""}`, desktopDir);
assertNoSecrets(path.join(root, "dist-desktop", "win-unpacked", "resources"));

console.log("\nWindows installer ready in: dist-desktop/");
