import crypto from "crypto";
import fs from "fs";
import path from "path";

/**
 * Crash-safe, concurrency-safe atomic file write for Windows NTFS:
 * 1. Writes to a unique sibling temp file (crypto random suffix prevents same-ms collisions)
 * 2. Calls fsyncSync() so OS flushes bytes to physical disk
 * 3. Atomically replaces the target path via renameSync() with short retry on transient Windows EPERM/EBUSY
 */
export function atomicWriteFileSync(
  filePath: string,
  data: Buffer | string,
  opts?: { keepBackupCopy?: boolean }
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  const uniq = crypto.randomBytes(6).toString("hex");
  const tmpPath = `${filePath}.tmp.${process.pid}.${uniq}`;
  const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const fd = fs.openSync(tmpPath, "w");
  try {
    fs.writeSync(fd, buf, 0, buf.length, 0);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  if (opts?.keepBackupCopy && fs.existsSync(/*turbopackIgnore: true*/ filePath)) {
    try {
      fs.copyFileSync(/*turbopackIgnore: true*/ filePath, `${filePath}.bak`);
    } catch {
      // non-fatal
    }
  }

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") {
        break;
      }
      // Brief synchronous spin wait (5-20ms) for concurrent Windows reader handle release
      const until = Date.now() + 5 * (attempt + 1);
      while (Date.now() < until) {
        // yield
      }
    }
  }

  try {
    if (fs.existsSync(/*turbopackIgnore: true*/ tmpPath)) fs.unlinkSync(tmpPath);
  } catch {
    // ignore cleanup failure
  }
  throw lastErr;
}

/** Reads a file, falling back to `<filePath>.bak` if primary is missing or unreadable. */
export function readWithBackupFallback(filePath: string): string | null {
  for (const candidate of [filePath, `${filePath}.bak`]) {
    if (!fs.existsSync(/*turbopackIgnore: true*/ candidate)) continue;
    try {
      const content = fs.readFileSync(/*turbopackIgnore: true*/ candidate, "utf8");
      if (content.trim().length > 0) return content;
    } catch {
      // try fallback
    }
  }
  return null;
}
