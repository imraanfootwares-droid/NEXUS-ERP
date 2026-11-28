import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { env, getAuthSecret } from "@/lib/env";
import { atomicWriteFileSync } from "@/lib/fs/atomic";
import type { BucketKind } from "@/lib/storage/s3-client";

/** Resolves the desktop app data directory (Windows %APPDATA%\NexusERP or NEXUS_DATA_DIR). */
export function getDesktopDataDir(): string {
  if (env.NEXUS_DATA_DIR) {
    return path.resolve(env.NEXUS_DATA_DIR);
  }
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "NexusERP");
}

export function getLocalStorageRoot(kind: BucketKind): string {
  const dir = path.join(getDesktopDataDir(), "storage", kind);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Resolves a storage key safely inside the bucket root, blocking path traversal & drive injection. */
export function resolveLocalObjectPath(kind: BucketKind, key: string): string {
  const root = path.resolve(getLocalStorageRoot(kind));
  if (key.includes("\0") || key.includes(":")) {
    throw new Error("Invalid storage key.");
  }
  const cleaned = key.replace(/^\/+/, "").replace(/\\/g, "/");
  if (!cleaned || cleaned.includes("..")) {
    throw new Error("Invalid storage key.");
  }
  const full = path.resolve(root, cleaned);
  if (!full.startsWith(root + path.sep) && full !== root) {
    throw new Error("Storage key escapes root directory.");
  }
  return full;
}

export function localUploadBuffer(kind: BucketKind, key: string, body: Buffer | Uint8Array): void {
  const full = resolveLocalObjectPath(kind, key);
  atomicWriteFileSync(full, Buffer.from(body));
}

export function localReadBuffer(kind: BucketKind, key: string): Buffer | null {
  const full = resolveLocalObjectPath(kind, key);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null;
  return fs.readFileSync(full);
}

export function localHeadObject(
  kind: BucketKind,
  key: string
): { exists: boolean; contentLength: number; contentType?: string } {
  try {
    const full = resolveLocalObjectPath(kind, key);
    if (!fs.existsSync(full)) return { exists: false, contentLength: 0 };
    const stat = fs.statSync(full);
    return {
      exists: stat.isFile(),
      contentLength: stat.size,
      contentType: guessContentType(full),
    };
  } catch {
    return { exists: false, contentLength: 0 };
  }
}

export function localDeleteObject(kind: BucketKind, key: string): void {
  try {
    const full = resolveLocalObjectPath(kind, key);
    if (fs.existsSync(full)) fs.unlinkSync(full);
  } catch {
    // ignore missing
  }
}

export function localListObjectsByPrefix(
  kind: BucketKind,
  prefix: string,
  maxKeys = 1000
): Array<{ key: string; size: number; lastModified?: Date }> {
  const root = path.resolve(getLocalStorageRoot(kind));
  const normPrefix = prefix.replace(/^\/+/, "").replace(/\\/g, "/");
  const results: Array<{ key: string; size: number; lastModified?: Date }> = [];

  function walk(dir: string) {
    if (results.length >= maxKeys || !fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (results.length >= maxKeys) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(root, full).replace(/\\/g, "/");
        if (!normPrefix || rel.startsWith(normPrefix)) {
          const stat = fs.statSync(full);
          results.push({ key: rel, size: stat.size, lastModified: stat.mtime });
        }
      }
    }
  }

  walk(root);
  return results;
}

export function guessContentType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".webp") return "image/webp";
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".svg") return "image/svg+xml";
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".gz") return "application/gzip";
  if (ext === ".xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (ext === ".json") return "application/json";
  return "application/octet-stream";
}

interface UploadTokenPayload {
  kind: BucketKind;
  key: string;
  contentType: string;
  contentLength: number;
  exp: number;
}

function signTokenData(data: string): string {
  const secret = Buffer.from(getAuthSecret());
  return crypto.createHmac("sha256", secret).update(data).digest("base64url");
}

export function createLocalUploadUrl(opts: {
  kind: BucketKind;
  key: string;
  contentType: string;
  contentLength: number;
  expiresInSeconds?: number;
}): string {
  const payload: UploadTokenPayload = {
    kind: opts.kind,
    key: opts.key,
    contentType: opts.contentType,
    contentLength: opts.contentLength,
    exp: Math.floor(Date.now() / 1000) + (opts.expiresInSeconds ?? 300),
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signTokenData(encoded);
  // Relative URL always targets the active localhost Electron server regardless of ephemeral port
  return `/api/local-storage/upload?token=${encoded}.${sig}`;
}

export function verifyLocalUploadToken(token: string): UploadTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expected = signTokenData(encoded);
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as UploadTokenPayload;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}
