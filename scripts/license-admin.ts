import crypto from "crypto";
import fs from "fs";
import path from "path";
import { FEATURE_KEYS, type FeatureKey, type TierKey } from "../src/lib/constants/saas";
import {
  generateLicenseKeyPair,
  signLicensePayload,
  signPasswordOverridePayload,
  type PasswordOverridePayload,
} from "../src/lib/licensing/crypto";
import type { LicensePayload } from "../src/lib/licensing/types";

/**
 * Super Admin Offline License CLI — works 100% offline with zero servers!
 *
 * Commands:
 *   npx tsx scripts/license-admin.ts keygen
 *   npx tsx scripts/license-admin.ts issue   --shop="Shree Footwear" --machine="NX-XXXX-XXXX-XXXX" --tier=tier_3 --due=2027-01-01 --amount=1499 --contact="+91-9876543210"
 *   npx tsx scripts/license-admin.ts upgrade --shop="Shree Footwear" --machine="NX-XXXX-XXXX-XXXX" --tier=tier_4 --features=+daily_backups,-public_website_cms --due=2027-01-01
 *   npx tsx scripts/license-admin.ts grace   --shop="Shree Footwear" --machine="NX-XXXX-XXXX-XXXX" --tier=tier_2 --due=2026-12-01 --grace-days=5 --amount=999
 *   npx tsx scripts/license-admin.ts block   --shop="Shree Footwear" --machine="NX-XXXX-XXXX-XXXX" --amount=999 --message="Payment overdue"
 */
function parseFeatureOverrides(raw?: string): Partial<Record<FeatureKey, boolean>> | null {
  if (!raw) return null;
  const valid = new Set<string>(FEATURE_KEYS);
  const out: Partial<Record<FeatureKey, boolean>> = {};
  for (const token of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const enabled = !token.startsWith("-");
    const key = token.replace(/^[+-]/, "");
    if (!valid.has(key)) {
      throw new Error(`Unknown feature key "${key}". Valid keys: ${FEATURE_KEYS.join(", ")}`);
    }
    out[key as FeatureKey] = enabled;
  }
  return Object.keys(out).length > 0 ? out : null;
}
function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const arg of argv) {
    if (arg.startsWith("--")) {
      const idx = arg.indexOf("=");
      if (idx > -1) out[arg.slice(2, idx)] = arg.slice(idx + 1);
      else out[arg.slice(2)] = "true";
    }
  }
  return out;
}

const KEYS_DIR = path.resolve(process.cwd(), ".license-keys");
const PRIV_PATH = path.join(KEYS_DIR, "private.pem");
const PUB_PATH = path.join(KEYS_DIR, "public.pem");

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);

  if (cmd === "keygen") {
    fs.mkdirSync(KEYS_DIR, { recursive: true });
    if (fs.existsSync(PRIV_PATH) && args.force !== "true") {
      console.error(`Keys already exist in ${KEYS_DIR}. Pass --force to overwrite.`);
      process.exit(1);
    }
    const { publicKeyPem, privateKeyPem } = generateLicenseKeyPair();
    fs.writeFileSync(PRIV_PATH, privateKeyPem, { mode: 0o600 });
    fs.writeFileSync(PUB_PATH, publicKeyPem, "utf8");
    console.log("Generated Ed25519 Super Admin license keypair:");
    console.log(`  Private key (KEEP SECRET, NEVER SHIP): ${PRIV_PATH}`);
    console.log(`  Public key  (embed in desktop build):  ${PUB_PATH}`);
    return;
  }

  if (!fs.existsSync(PRIV_PATH)) {
    console.error("No private key found. Run `npx tsx scripts/license-admin.ts keygen` first.");
    process.exit(1);
  }
  const privateKeyPem = fs.readFileSync(PRIV_PATH, "utf8");

  if (cmd === "issue" || cmd === "upgrade" || cmd === "grace" || cmd === "block") {
    const shopName = args.shop || "Nexus Shop";
    const machineId = args.machine || "*";
    const licenseId = args.id || `LIC-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const amountDue = Number(args.amount ?? 0);
    const tierArg = (args.tier || "tier_1") as TierKey;
    if (!["tier_1", "tier_2", "tier_3", "tier_4"].includes(tierArg)) {
      console.error(`Invalid --tier="${tierArg}". Must be tier_1, tier_2, tier_3, or tier_4.`);
      process.exit(1);
    }
    const featureOverrides = parseFeatureOverrides(args.features);
    const dueDate = args.due
      ? new Date(args.due.includes("T") ? args.due : `${args.due}T23:59:59.000Z`).toISOString()
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const customGraceUntil =
      cmd === "grace"
        ? new Date(Date.now() + Math.max(1, Number(args["grace-days"] ?? 3)) * 24 * 60 * 60 * 1000).toISOString()
        : null;

    const payload: LicensePayload = {
      v: 1,
      licenseId,
      shopName,
      machineId,
      status: cmd === "block" ? "blocked" : "active",
      tier: tierArg,
      featureOverrides,
      maxUsers: args["max-users"] ? Number(args["max-users"]) : undefined,
      maxBranches: args["max-branches"] ? Number(args["max-branches"]) : undefined,
      maxStorageMb: args["max-storage-mb"] ? Number(args["max-storage-mb"]) : undefined,
      dueDate,
      amountDue,
      currency: "INR",
      reminderDays: Number(args["reminder-days"] ?? 3),
      autoGraceDays: Number(args["auto-grace-days"] ?? 2),
      customGraceUntil,
      message: args.message ?? null,
      contact: args.contact ?? null,
      issuedAt: new Date().toISOString(),
      leaseExpiresAt: null,
      nonce: crypto.randomBytes(8).toString("hex"),
    };

    const token = signLicensePayload(payload, privateKeyPem);
    console.log(`\n=== Signed ${cmd.toUpperCase()} Code for ${shopName} (${machineId}, ${tierArg}) ===\n`);
    console.log(token);
    console.log("\nSend this code to the shop owner to paste into Nexus ERP Desktop.\n");
    return;
  }

  if (cmd === "reset-pw") {
    const machineId = args.machine || "*";
    const targetIdentifier = args.user ? args.user.trim().toLowerCase() : null;
    const hours = Math.max(1, Math.min(168, Number(args.hours ?? 24) || 24));
    const now = Date.now();
    const payload: PasswordOverridePayload = {
      v: 1,
      machineId,
      targetIdentifier,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + hours * 60 * 60 * 1000).toISOString(),
      nonce: crypto.randomBytes(8).toString("hex"),
    };
    const token = signPasswordOverridePayload(payload, privateKeyPem);
    console.log(
      `\n=== One-Time Offline Password Override Code (${machineId}, valid ${hours}h${targetIdentifier ? `, user=${targetIdentifier}` : ""}) ===\n`
    );
    console.log(token);
    console.log("\nSend this code to the shop owner to paste into Login -> Forgot Password -> Super Admin Override Code.\n");
    return;
  }

  console.log("Usage: tsx scripts/license-admin.ts <keygen|issue|upgrade|grace|block|reset-pw> [--options]");
}

main();
