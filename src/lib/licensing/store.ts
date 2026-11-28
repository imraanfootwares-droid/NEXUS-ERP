import fs from "fs";
import path from "path";
import { env, isDesktopMode } from "@/lib/env";
import { atomicWriteFileSync } from "@/lib/fs/atomic";
import {
  signLocalEnvelope,
  verifyLicenseToken,
  verifyLocalEnvelope,
  verifyPasswordOverrideToken,
  type PasswordOverridePayload,
} from "@/lib/licensing/crypto";
import { formatMachineCode, getMachineId } from "@/lib/licensing/machine-id";
import { evaluateLicense } from "@/lib/licensing/state-machine";
import type { LicenseEvaluation, LocalLicenseStoreData } from "@/lib/licensing/types";
import { getDesktopDataDir } from "@/lib/storage/local-storage";

interface SignedStoreFile {
  data: LocalLicenseStoreData;
  sig: string;
}

function getLicensePublicKey(): string {
  return (env.NEXUS_LICENSE_PUBLIC_KEY || "").replace(/\\n/g, "\n").trim();
}

function getStorePath(): string {
  const dir = getDesktopDataDir();
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "license.dat");
}

/** Secondary clock watermark file to catch naive deletion of license.dat. */
function getWatermarkPath(): string {
  const dir = path.join(getDesktopDataDir(), ".sys");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "wm.dat");
}

function getEnvelopeSecret(machineId: string): string {
  return `${machineId}::${getLicensePublicKey().slice(0, 64) || "nexus-desktop-v1"}`;
}

function readWatermark(machineId: string): number {
  const basePath = getWatermarkPath();
  for (const candidate of [basePath, `${basePath}.bak`]) {
    if (!fs.existsSync(/*turbopackIgnore: true*/ candidate)) continue;
    try {
      const raw = fs.readFileSync(/*turbopackIgnore: true*/ candidate, "utf8");
      const parsed = JSON.parse(raw) as { ts: number; sig: string };
      if (verifyLocalEnvelope(String(parsed.ts), parsed.sig, getEnvelopeSecret(machineId))) {
        return Number(parsed.ts) || 0;
      }
    } catch {
      // Corrupt primary watermark -> fall through to .bak
    }
  }
  return 0;
}

function writeWatermark(machineId: string, ts: number): void {
  const sig = signLocalEnvelope(String(ts), getEnvelopeSecret(machineId));
  atomicWriteFileSync(getWatermarkPath(), JSON.stringify({ ts, sig }), { keepBackupCopy: true });
}

export function readLicenseStore(): LocalLicenseStoreData {
  const machineId = getMachineId();
  const wm = readWatermark(machineId);
  const empty: LocalLicenseStoreData = {
    token: null,
    highestSeenMs: wm,
    redeemedNonces: [],
    lastSyncedAt: null,
    lastServerTimeMs: null,
    lockNotifiedAt: null,
  };

  const basePath = getStorePath();
  let hadCorruptFile = false;
  for (const candidate of [basePath, `${basePath}.bak`]) {
    if (!fs.existsSync(/*turbopackIgnore: true*/ candidate)) continue;
    try {
      const rawFile = fs.readFileSync(/*turbopackIgnore: true*/ candidate, "utf8");
      const parsed = JSON.parse(rawFile) as SignedStoreFile;
      if (!parsed || typeof parsed !== "object" || !parsed.data || typeof parsed.sig !== "string") {
        hadCorruptFile = true;
        continue;
      }
      const raw = JSON.stringify(parsed.data);
      if (verifyLocalEnvelope(raw, parsed.sig, getEnvelopeSecret(machineId))) {
        return {
          ...empty,
          ...parsed.data,
          highestSeenMs: Math.max(wm, parsed.data.highestSeenMs || 0),
        };
      }
      hadCorruptFile = true;
    } catch {
      hadCorruptFile = true;
    }
  }

  // Both primary & .bak missing or corrupt -> fail closed safely with monotonic watermark
  return hadCorruptFile ? { ...empty, highestSeenMs: Math.max(wm, Date.now()) } : empty;
}

export function writeLicenseStore(data: LocalLicenseStoreData): void {
  const machineId = getMachineId();
  const raw = JSON.stringify(data);
  const sig = signLocalEnvelope(raw, getEnvelopeSecret(machineId));
  atomicWriteFileSync(getStorePath(), JSON.stringify({ data, sig }), { keepBackupCopy: true });
  if (data.highestSeenMs > 0) {
    writeWatermark(machineId, data.highestSeenMs);
  }
}

/** Throttle watermark disk writes to once every 30s so burst traffic never hammers NTFS. */
const WATERMARK_WRITE_INTERVAL_MS = 30_000;
let lastWatermarkFlushMs = 0;

/**
 * Evaluates the current desktop license state and advances the monotonic clock watermark.
 * Never deletes any ERP data.
 */
export function getDesktopLicenseStatus(): LicenseEvaluation | null {
  if (!isDesktopMode()) return null;
  const pubKey = getLicensePublicKey();
  const machineId = getMachineId();
  const store = readLicenseStore();
  const nowMs = Date.now();

  // If no public key is configured (e.g. local dev without keys), treat as unlocked dev mode
  if (!pubKey) {
    return {
      state: "ACTIVE",
      reason: "ok",
      locked: false,
      daysUntilDue: 30,
      graceHoursLeft: null,
      amountDue: 0,
      currency: "INR",
      dueDate: null,
      effectiveGraceUntil: null,
      shopName: "Local Development Shop",
      licenseId: "dev-local",
      tier: "tier_4",
      featureOverrides: null,
      maxUsers: null,
      maxBranches: null,
      maxStorageMb: null,
      message: "Development mode (no license public key configured).",
      contact: null,
      machineId,
      machineCode: formatMachineCode(machineId),
      lastSyncedAt: store.lastSyncedAt,
    };
  }

  const evaluation = evaluateLicense({
    token: store.token,
    publicKeyPem: pubKey,
    machineId,
    nowMs,
    highestSeenMs: store.highestSeenMs,
    lastSyncedAt: store.lastSyncedAt,
  });

  // Advance monotonic clock watermark (throttled to avoid per-request fsync contention under load)
  if (nowMs > store.highestSeenMs && nowMs - lastWatermarkFlushMs >= WATERMARK_WRITE_INTERVAL_MS) {
    lastWatermarkFlushMs = nowMs;
    store.highestSeenMs = nowMs;
    try {
      writeLicenseStore(store);
    } catch {
      // Non-fatal transient lock; next interval will flush
    }
  }

  return evaluation;
}

/**
 * Applies a signed license token or offline unlock/grace code from Super Admin.
 * Enforces Ed25519 signature, machine binding, and anti-replay nonce check.
 * When a brand-new Super Admin token (or authoritative serverTimeMs) arrives,
 * safely resets a corrupted/future clock watermark so Super Admin can always rescue a PC.
 */
export function applySignedLicenseToken(
  token: string,
  opts?: { serverTimeMs?: number; skipNonceCheck?: boolean }
): { ok: true; evaluation: LicenseEvaluation } | { ok: false; error: string } {
  const pubKey = getLicensePublicKey();
  if (!pubKey) {
    return { ok: false, error: "License public key is not configured in this build." };
  }

  const payload = verifyLicenseToken(token, pubKey);
  if (!payload) {
    return { ok: false, error: "Invalid or corrupted unlock code. Check the code and try again." };
  }

  const machineId = getMachineId();
  const shortCode = formatMachineCode(machineId);
  const machineOk =
    payload.machineId === "*" ||
    payload.machineId === machineId ||
    payload.machineId.toUpperCase() === shortCode;

  if (!machineOk) {
    return {
      ok: false,
      error: `This code was issued for another PC. Send your Machine Code (${shortCode}) to the administrator.`,
    };
  }

  const store = readLicenseStore();
  const cleanedToken = token.trim().replace(/\s+/g, "");
  const isFreshNonce = !store.redeemedNonces.includes(payload.nonce);

  // Anti-replay check for offline codes (ignore if identical token is re-synced online)
  if (!opts?.skipNonceCheck && store.token !== cleanedToken && !isFreshNonce) {
    return { ok: false, error: "This unlock code has already been used. Ask the administrator for a new code." };
  }

  const issuedMs = Date.parse(payload.issuedAt);
  if (!opts?.skipNonceCheck && store.token && store.token !== cleanedToken) {
    const currentPayload = verifyLicenseToken(store.token, pubKey);
    if (currentPayload && Date.parse(currentPayload.issuedAt) > issuedMs) {
      return {
        ok: false,
        error: "This code is older than your current license. Ask the administrator for a new code.",
      };
    }
  }
  const nowMs = opts?.serverTimeMs ?? Date.now();
  // Authoritative server sync OR a brand-new Super Admin signed offline code can rescue a bad BIOS clock
  const nextHighestSeenMs =
    typeof opts?.serverTimeMs === "number"
      ? opts.serverTimeMs
      : isFreshNonce && Number.isFinite(issuedMs)
      ? Math.max(issuedMs, Date.now())
      : Math.max(store.highestSeenMs, nowMs);

  const nextNonces = isFreshNonce
    ? [...store.redeemedNonces.slice(-99), payload.nonce]
    : store.redeemedNonces;

  const updated: LocalLicenseStoreData = {
    ...store,
    token: cleanedToken,
    highestSeenMs: nextHighestSeenMs,
    redeemedNonces: nextNonces,
    lastSyncedAt: opts?.serverTimeMs ? new Date(opts.serverTimeMs).toISOString() : store.lastSyncedAt,
    lastServerTimeMs: opts?.serverTimeMs ?? store.lastServerTimeMs,
  };
  writeLicenseStore(updated);

  const evaluation = evaluateLicense({
    token: updated.token,
    publicKeyPem: pubKey,
    machineId,
    nowMs,
    highestSeenMs: updated.highestSeenMs,
    lastSyncedAt: updated.lastSyncedAt,
  });

  return { ok: true, evaluation };
}

/**
 * Syncs with the lightweight Cloudflare License Server when online.
 * Also reports auto-lock events to Super Admin so overdue shops appear immediately.
 */
export async function syncDesktopLicenseOnline(): Promise<{
  synced: boolean;
  evaluation: LicenseEvaluation | null;
  error?: string;
}> {
  const current = getDesktopLicenseStatus();
  if (!current) return { synced: false, evaluation: null };

  const baseUrl = (env.NEXUS_LICENSE_SERVER_URL || "").replace(/\/+$/, "");
  if (!baseUrl) {
    return { synced: false, evaluation: current, error: "Offline-only mode (no license server configured)." };
  }

  const store = readLicenseStore();
  try {
    const res = await fetch(`${baseUrl}/v1/license/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        machineId: current.machineId,
        machineCode: current.machineCode,
        licenseId: current.licenseId,
        currentState: current.state,
        currentReason: current.reason,
        locked: current.locked,
        currentToken: store.token,
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      return { synced: false, evaluation: current, error: `License server returned HTTP ${res.status}` };
    }

    const body = (await res.json()) as {
      token?: string;
      serverTimeMs?: number;
      error?: string;
    };

    if (body.token) {
      const applied = applySignedLicenseToken(body.token, {
        serverTimeMs: body.serverTimeMs ?? Date.now(),
        skipNonceCheck: true,
      });
      if (applied.ok) {
        return { synced: true, evaluation: applied.evaluation };
      }
      return { synced: false, evaluation: current, error: applied.error };
    }

    return { synced: true, evaluation: current };
  } catch (err) {
    return {
      synced: false,
      evaluation: current,
      error: err instanceof Error ? err.message : "Could not reach license server (offline).",
    };
  }
}

/** Server-side guard to call inside mutations / API routes. */
export function assertDesktopLicenseActive(): void {
  const status = getDesktopLicenseStatus();
  if (status?.locked) {
    throw new Error(status.message || "Desktop license is locked. Payment or administrator approval required.");
  }
}

/**
 * Verifies & consumes a 1-time Ed25519-signed Super Admin Password Override code (`NXPW1...`).
 * Works 100% offline on Desktop PCs; enforces signature, Machine Code binding, expiry, and anti-replay.
 */
export function redeemPasswordOverrideCode(
  code: string
): { ok: true; payload: PasswordOverridePayload } | { ok: false; error: string } {
  const pubKey = getLicensePublicKey();
  if (!pubKey) {
    return { ok: false, error: "Password override key is not configured in this build." };
  }

  const payload = verifyPasswordOverrideToken(code, pubKey);
  if (!payload) {
    return { ok: false, error: "Invalid or corrupted Super Admin password override code." };
  }

  const machineId = getMachineId();
  const shortCode = formatMachineCode(machineId);
  const machineOk =
    payload.machineId === "*" ||
    payload.machineId === machineId ||
    payload.machineId.toUpperCase() === shortCode;

  if (!machineOk) {
    return {
      ok: false,
      error: `This override code was generated for another PC. Share your Machine Code (${shortCode}) with Super Admin.`,
    };
  }

  const expMs = Date.parse(payload.expiresAt);
  if (!Number.isFinite(expMs) || Date.now() > expMs) {
    return { ok: false, error: "This password override code has expired. Ask Super Admin for a fresh code." };
  }

  const store = readLicenseStore();
  if (store.redeemedNonces.includes(payload.nonce)) {
    return { ok: false, error: "This one-time password override code has already been used." };
  }

  const updated: LocalLicenseStoreData = {
    ...store,
    redeemedNonces: [...store.redeemedNonces.slice(-99), payload.nonce],
  };
  writeLicenseStore(updated);

  return { ok: true, payload };
}
