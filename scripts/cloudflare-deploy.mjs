/**
 * Releases the web app to Cloudflare: database changes first, then the new code,
 * so the live site never runs against an older database. If a database change
 * fails, nothing is deployed and the current site stays online.
 *
 *   npm run deploy
 */
import { spawnSync } from "node:child_process";

function run(title, command, args, extraEnv = {}) {
  console.log(`\n=== ${title}`);
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, ...extraEnv },
  });
  if (result.status !== 0) {
    console.error(`\nStopped at: ${title}. Nothing after this step was run.`);
    process.exit(result.status ?? 1);
  }
}

run("Updating the live database (db/migrations)", "npx", ["tsx", "scripts/migrate.ts"]);

// Blank values stop the secrets in .env.local from being built into the Worker.
// The live Worker reads its own secrets, which are stored in Cloudflare.
run("Building and deploying to Cloudflare", "npx", ["vinext-cloudflare", "deploy"], {
  DATABASE_URL: "",
  DATABASE_URL_UNPOOLED: "",
  DATABASE_URL_MIGRATE: "",
  S3_ENDPOINT: "",
  S3_ACCESS_KEY_ID: "",
  S3_SECRET_ACCESS_KEY: "",
  NEXUS_LICENSE_PRIVATE_KEY: "",
  AUTH_SECRET: "",
  CRON_SECRET: "",
  APP_OWNER_BOOTSTRAP_TOKEN: "",
});

console.log("\nDeployed. Open https://app.erp-nexus.workers.dev to check it.");
