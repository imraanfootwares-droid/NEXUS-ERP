// Starts a throwaway copy of the Windows app's database and runs every feature test.
//   npm run test:windows
import { execFileSync, spawnSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import { createRequire } from "module";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(root, "desktop", "package.json"));
const { Pool } = require("pg");
const pgBin = path.join(root, "desktop/node_modules/@embedded-postgres/windows-x64/native/bin");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-features-"));
const pgdata = path.join(tmp, "pgdata");

const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
const port = await freePort();
const pg = (args) => execFileSync(path.join(pgBin, args[0]), args.slice(1), { windowsHide: true, stdio: "ignore" });

let code = 1;
try {
  pg(["initdb.exe", "-D", pgdata, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--no-locale"]);
  pg(["pg_ctl.exe", "-D", pgdata, "-l", path.join(tmp, "pg.log"), "-o", `-p ${port} -h 127.0.0.1`, "-w", "start"]);
  const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
  const pool = new Pool({ connectionString: databaseUrl });
  const migrations = path.join(root, "db/migrations");
  for (const file of fs.readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) {
    await pool.query(fs.readFileSync(path.join(migrations, file), "utf8"));
  }
  await pool.end();

  // A key pair made for this run only; the real signing key is never used.
  const keys = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  // A file or folder given on the command line runs just that; otherwise every integration test.
  const args = process.argv.slice(2);
  const targets = args.some((a) => !a.startsWith("-")) ? args : ["src/__integration__", ...args];
  const result = spawnSync("npx", ["vitest", "run", "--project", "db", ...targets], {
    cwd: root,
    stdio: "inherit",
    shell: true,
    env: {
      ...process.env,
      NEXUS_WINDOWS_TEST: "1",
      NODE_ENV: "production",
      DEPLOYMENT_TARGET: "desktop",
      DATABASE_URL: databaseUrl,
      DATABASE_URL_UNPOOLED: "",
      DATABASE_URL_MIGRATE: "",
      S3_ENDPOINT: "",
      S3_ACCESS_KEY_ID: "",
      S3_SECRET_ACCESS_KEY: "",
      AUTH_SECRET: crypto.randomBytes(32).toString("hex"),
      NEXUS_DATA_DIR: path.join(tmp, "appdata"),
      NEXUS_LICENSE_PUBLIC_KEY: keys.publicKey,
      NEXUS_LICENSE_PRIVATE_KEY: "",
      NEXUS_TEST_PRIVATE_KEY: keys.privateKey,
      NEXUS_CLOUD_URL: "",
    },
  });
  code = result.status ?? 1;
} finally {
  try {
    pg(["pg_ctl.exe", "-D", pgdata, "-m", "fast", "stop"]);
  } catch {
    // already stopped
  }
}
process.exit(code);
