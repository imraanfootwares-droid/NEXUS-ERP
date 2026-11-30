import crypto from "crypto";
import { copyBackupToChosenFolder } from "@/lib/backups/backup-copies";
import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import zlib from "zlib";
import { env } from "@/lib/env";
import { getPool } from "@/lib/db";
import { RESTORE_TABLE_ORDER, restoreRowsIntoDb, type SnapshotData, type SnapshotRow } from "@/lib/backups/restorer";
import { getMachineId } from "@/lib/licensing/machine-id";
import { getDesktopLicenseStatus } from "@/lib/licensing/store";
import {
  getDesktopDataDir,
  localListObjectsByPrefix,
  localReadBuffer,
  localUploadBuffer,
} from "@/lib/storage/local-storage";

const ARCHIVE_MAGIC = Buffer.from("NXBK01", "ascii"); // 6 bytes

/** In-process mutex preventing concurrent backup/restore calls from colliding or deadlocking. */
let backupOpTail: Promise<unknown> = Promise.resolve();
function withBackupMutex<T>(fn: () => Promise<T>): Promise<T> {
  const next = backupOpTail.then(fn, fn);
  backupOpTail = next.catch(() => undefined);
  return next;
}

export interface DesktopBackupBundle {
  version: 1;
  createdAt: string;
  machineId: string;
  tables: SnapshotData;
  assets: Array<{ kind: "public" | "private"; key: string; dataBase64: string }>;
}

/**
 * Derives a portable AES-256 encryption key tied to your build's backup secret or
 * embedded Super Admin public key — NEVER the random per-PC AUTH_SECRET —
 * so a backup created on a corrupted PC can always be decrypted & restored on a brand-new PC!
 */
function deriveEncryptionKey(secretOverride?: string): Buffer {
  const pubKeyNormalized = (env.NEXUS_LICENSE_PUBLIC_KEY || "").replace(/\\n/g, "\n").trim();
  const secret =
    secretOverride ||
    env.NEXUS_BACKUP_ENCRYPTION_KEY ||
    (pubKeyNormalized ? `nexus-vault-v1::${pubKeyNormalized}` : "nexus-erp-desktop-backup-default-key");
  return crypto.createHash("sha256").update(secret).digest();
}

/** Compresses and encrypts a DesktopBackupBundle into a tamper-evident `.nexusbackup` buffer. */
export function encryptBackupBundle(bundle: DesktopBackupBundle, secretOverride?: string): Buffer {
  const jsonBuf = Buffer.from(JSON.stringify(bundle), "utf8");
  const gz = zlib.gzipSync(jsonBuf, { level: 6 });
  const key = deriveEncryptionKey(secretOverride);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(gz), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([ARCHIVE_MAGIC, iv, tag, encrypted]);
}

/** Verifies, decrypts, and decompresses a `.nexusbackup` buffer. */
export function decryptBackupBundle(archive: Buffer, secretOverride?: string): DesktopBackupBundle {
  if (archive.length < ARCHIVE_MAGIC.length + 12 + 16 + 1) {
    throw new Error("Backup file is corrupted or truncated.");
  }
  const magic = archive.subarray(0, ARCHIVE_MAGIC.length);
  if (!magic.equals(ARCHIVE_MAGIC)) {
    throw new Error("Invalid backup file format (expected .nexusbackup).");
  }
  const iv = archive.subarray(6, 18);
  const tag = archive.subarray(18, 34);
  const ciphertext = archive.subarray(34);

  const key = deriveEncryptionKey(secretOverride);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const gz = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const jsonStr = zlib.gunzipSync(gz).toString("utf8");
  const parsed = JSON.parse(jsonStr) as DesktopBackupBundle;
  if (parsed.version !== 1 || !parsed.tables) {
    throw new Error("Unsupported backup archive version.");
  }
  return parsed;
}

export function getLocalBackupsDir(): string {
  const dir = path.join(getDesktopDataDir(), "backups");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/*
 * Backups are written and read as a stream, so a shop of any size can be backed up
 * and restored. File layout: "NXBK02", 12-byte IV, AES-256-GCM of gzip of one JSON
 * record per line, then the 16-byte authentication tag. Older "NXBK01" files (one
 * block held in memory) are still read.
 */
const STREAM_MAGIC = Buffer.from("NXBK02", "ascii");
const HEADER_BYTES = STREAM_MAGIC.length + 12;
const TAG_BYTES = 16;

type BackupRecord =
  | ["meta", { version: 2; createdAt: string; machineId: string }]
  | ["row", string, Record<string, unknown>]
  | ["asset", "public" | "private", string, string]
  | ["end", number, number];

const AS_TEXT = { getTypeParser: () => (value: string) => value } as unknown as import("pg").CustomTypesConfig;

/** Captures a full consistent snapshot of every table and every uploaded photo. */
export async function captureDesktopBackup(): Promise<{
  filePath: string;
  filename: string;
  sizeBytes: number;
  tableCount: number;
  rowCount: number;
  assetCount: number;
  /** The extra copy in the folder the shop chose: copied, or why not (null error = copies are off). */
  copy: { copied: boolean; error: string | null };
}> {
  return withBackupMutex(async () => {
    const stamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomBytes(2).toString("hex")}`;
    const filename = `nexus-backup-${stamp}.nexusbackup`;
    const filePath = path.join(getLocalBackupsDir(), filename);
    const partPath = `${filePath}.part`;
    const counts = { tables: 0, rows: 0, assets: 0 };

    pruneLocalBackups();
    const client = await getPool().connect();
    async function* records(): AsyncGenerator<string> {
      const line = (record: BackupRecord) => `${JSON.stringify(record)}\n`;
      yield line(["meta", { version: 2, createdAt: new Date().toISOString(), machineId: getMachineId() }]);
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
      const existingRes = await client.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public'"
      );
      const existing = new Set(existingRes.rows.map((r) => r.tablename));
      for (const table of RESTORE_TABLE_ORDER) {
        if (!existing.has(table)) continue;
        await client.query(`DECLARE backup_rows NO SCROLL CURSOR FOR SELECT * FROM public.${table}`);
        let found = false;
        for (;;) {
          // Postgres's own text, so dates and times come back exactly as they were.
          const res = await client.query<Record<string, string | null>>({ text: "FETCH 1000 FROM backup_rows", types: AS_TEXT });
          if (res.rows.length === 0) break;
          found = true;
          counts.rows += res.rows.length;
          yield res.rows.map((row) => line(["row", table, row])).join("");
        }
        await client.query("CLOSE backup_rows");
        if (found) counts.tables++;
      }
      await client.query("COMMIT");

      // Every product photo, logo and bill photo, one file at a time.
      for (const obj of localListObjectsByPrefix("public", "", Number.MAX_SAFE_INTEGER)) {
        const buf = localReadBuffer("public", obj.key);
        if (!buf) continue;
        counts.assets++;
        yield line(["asset", "public", obj.key, buf.toString("base64")]);
      }
      yield line(["end", counts.rows, counts.assets]);
    }

    try {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", deriveEncryptionKey(), iv);
      fs.writeFileSync(partPath, Buffer.concat([STREAM_MAGIC, iv]));
      await pipeline(
        Readable.from(records()),
        zlib.createGzip({ level: 6 }),
        cipher,
        fs.createWriteStream(partPath, { flags: "a" })
      );
      fs.appendFileSync(partPath, cipher.getAuthTag());
      // Read it all back BEFORE calling it a backup.
      await checkBackupFile(partPath);
      const fd = fs.openSync(partPath, "r+");
      try {
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(partPath, filePath);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      fs.rmSync(partPath, { force: true });
      throw err;
    } finally {
      client.release();
    }

    pruneLocalBackups();
    // Only a backup that was read back in full is copied to the shop's own folder.
    const copy = copyBackupToChosenFolder(filePath);
    return {
      filePath,
      filename,
      sizeBytes: fs.statSync(filePath).size,
      tableCount: counts.tables,
      rowCount: counts.rows,
      assetCount: counts.assets,
      copy,
    };
  });
}

function isStreamedBackup(filePath: string): boolean {
  const magic = Buffer.alloc(STREAM_MAGIC.length);
  const fd = fs.openSync(filePath, "r");
  try {
    fs.readSync(fd, magic, 0, magic.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  return magic.equals(STREAM_MAGIC);
}

/** Reads a backup record by record. Throws if the file is damaged or incomplete. */
async function* readBackupFile(filePath: string, secretOverride?: string): AsyncGenerator<BackupRecord> {
  if (!isStreamedBackup(filePath)) {
    const bundle = decryptBackupBundle(fs.readFileSync(filePath), secretOverride);
    let rows = 0;
    for (const table of RESTORE_TABLE_ORDER) {
      for (const row of bundle.tables[table] ?? []) {
        rows++;
        yield ["row", table, row];
      }
    }
    for (const asset of bundle.assets ?? []) yield ["asset", asset.kind, asset.key, asset.dataBase64];
    yield ["end", rows, bundle.assets?.length ?? 0];
    return;
  }

  const size = fs.statSync(filePath).size;
  if (size <= HEADER_BYTES + TAG_BYTES) throw new Error("Backup file is corrupted or truncated.");
  const iv = Buffer.alloc(12);
  const tag = Buffer.alloc(TAG_BYTES);
  const fd = fs.openSync(filePath, "r");
  try {
    fs.readSync(fd, iv, 0, 12, STREAM_MAGIC.length);
    fs.readSync(fd, tag, 0, TAG_BYTES, size - TAG_BYTES);
  } finally {
    fs.closeSync(fd);
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", deriveEncryptionKey(secretOverride), iv);
  decipher.setAuthTag(tag);
  const text = zlib.createGunzip();
  let failure: unknown = null;
  const finished = pipeline(
    fs.createReadStream(filePath, { start: HEADER_BYTES, end: size - TAG_BYTES - 1 }),
    decipher,
    text
  ).catch((err) => {
    failure = err;
  });

  let ended = false;
  // A photo makes one very long line, so its pieces are only joined when it ends.
  const pieces: string[] = [];
  text.setEncoding("utf8");
  try {
    for await (const chunk of text as AsyncIterable<string>) {
      let start = 0;
      for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
        pieces.push(chunk.slice(start, end));
        const record = JSON.parse(pieces.join("")) as BackupRecord;
        pieces.length = 0;
        start = end + 1;
        if (record[0] === "end") ended = true;
        yield record;
      }
      pieces.push(chunk.slice(start));
    }
  } catch (err) {
    failure = err;
  } finally {
    await finished;
  }
  if (failure || !ended) throw new Error("Backup file is corrupted or truncated.");
}

/** True when the backup is complete and holds a business (a row in tenants). */
async function backupHasShop(filePath: string): Promise<boolean> {
  // Read to the end: leaving the stream half-read would keep it open.
  let found = false;
  try {
    for await (const record of readBackupFile(filePath)) {
      if (record[0] === "row" && record[1] === "tenants") found = true;
    }
  } catch {
    return false;
  }
  return found;
}

/** Reads the whole file once: proves it is complete and says how many rows it holds. */
async function checkBackupFile(filePath: string): Promise<number> {
  let rows = 0;
  for await (const record of readBackupFile(filePath)) {
    if (record[0] === "row") rows++;
  }
  return rows;
}

/** Restores the database and photos from a backup file of any size. */
export async function restoreDesktopFromFile(filePath: string): Promise<{
  tablesRestored: number;
  rowsRestored: number;
  assetsRestored: number;
}> {
  return withBackupMutex(async () => {
    // A damaged file must never replace good data, so it is read completely first.
    if ((await checkBackupFile(filePath)) === 0) {
      throw new Error("Backup archive contains no tables; refusing to overwrite current database.");
    }
    let assetsRestored = 0;
    const asText = isStreamedBackup(filePath);
    async function* rows(): AsyncGenerator<SnapshotRow> {
      for await (const record of readBackupFile(filePath)) {
        if (record[0] === "row") yield { table: record[1], row: record[2], asText };
        if (record[0] === "asset") {
          localUploadBuffer(record[1], record[2], Buffer.from(record[3], "base64"));
          assetsRestored++;
        }
      }
    }
    const client = await getPool().connect();
    try {
      const res = await restoreRowsIntoDb(client, rows(), { clearExisting: true });
      // A backup from an older version, or from the web app, can say "web". On this PC the shop
      // is a Windows app shop, so the web app's yearly bill limit must never stop its billing.
      await client.query("UPDATE public.tenants SET app_channel = 'desktop' WHERE app_channel <> 'desktop'");
      return { ...res, assetsRestored };
    } finally {
      client.release();
    }
  });
}

/** Saves an incoming backup (from a file or the cloud) beside the others, then restores it. */
export async function restoreDesktopFromUpload(source: Readable): ReturnType<typeof restoreDesktopFromFile> {
  const temp = path.join(getLocalBackupsDir(), `incoming-${crypto.randomBytes(6).toString("hex")}.part`);
  try {
    await pipeline(source, fs.createWriteStream(temp));
    return await restoreDesktopFromFile(temp);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** Full path of one local backup (blocks path traversal), or null when it does not exist. */
export function resolveLocalBackup(filename: string): string | null {
  const safeName = path.basename(filename);
  if (!safeName.endsWith(".nexusbackup") || safeName !== filename) {
    throw new Error("Invalid backup filename.");
  }
  const full = path.join(getLocalBackupsDir(), safeName);
  return fs.existsSync(full) ? full : null;
}

/**
 * Automatic backups must never fill the drive and stop the shop from saving. Kept:
 * the newest 10, the newest of each day for 30 days and of each month for 2 years.
 */
export function backupsToRemove<T extends { filename: string; createdAt: string }>(list: T[], now = new Date()): string[] {
  const sorted = [...list].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const days = new Set<string>();
  const months = new Set<string>();
  return sorted
    .filter((backup, index) => {
      const age = now.getTime() - new Date(backup.createdAt).getTime();
      const day = backup.createdAt.slice(0, 10);
      const month = day.slice(0, 7);
      const keep =
        index < 10 || (age <= 30 * 86_400_000 && !days.has(day)) || (age <= 730 * 86_400_000 && !months.has(month));
      days.add(day);
      months.add(month);
      return !keep;
    })
    .map((b) => b.filename);
}

function pruneLocalBackups(): void {
  const dir = getLocalBackupsDir();
  const remove = (filename: string) => fs.rmSync(path.join(dir, filename), { force: true });
  // Half-written files left behind by a power cut.
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith(".part") && Date.now() - fs.statSync(path.join(dir, name)).mtimeMs > 86_400_000) remove(name);
  }
  for (const filename of backupsToRemove(listLocalBackups())) remove(filename);

  // On a nearly full drive, older copies make room. The newest 3 always stay.
  const remaining = listLocalBackups();
  const wanted = Math.max(2 * 1024 ** 3, 3 * (remaining[0]?.sizeBytes ?? 0));
  const disk = fs.statfsSync(dir);
  let free = disk.bavail * disk.bsize;
  while (free < wanted && remaining.length > 3) {
    const oldest = remaining.pop()!;
    remove(oldest.filename);
    free += oldest.sizeBytes;
  }
}

/** Uploads an encrypted `.nexusbackup` snapshot to your central Cloudflare R2 vault. */
export async function uploadBackupToCloudBase(filePath: string): Promise<{
  ok: boolean;
  key?: string;
  error?: string;
}> {
  const baseUrl = (env.NEXUS_LICENSE_SERVER_URL || "").replace(/\/+$/, "");
  if (!baseUrl) {
    return { ok: false, error: "Cloud backup server URL is not configured (saved locally only)." };
  }
  const lic = getDesktopLicenseStatus();
  if (!lic?.licenseId) {
    return { ok: false, error: "Active license required to upload backup to cloud base." };
  }

  try {
    const archive = await fs.openAsBlob(filePath);
    const res = await fetch(`${baseUrl}/v1/backup/upload`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-License-Id": lic.licenseId,
        "X-Machine-Id": lic.machineId,
      },
      body: archive,
      // Slow shop connections: allow for 50 KB a second on top of one minute.
      signal: AbortSignal.timeout(60_000 + Math.ceil(archive.size / 50)),
    });
    if (res.status === 413) {
      return { ok: false, error: "The backup is too large for one cloud upload. The copy on this PC is saved." };
    }
    const body = (await res.json()) as { ok?: boolean; key?: string; error?: string };
    if (!res.ok || !body.ok) {
      return { ok: false, error: body.error || `Cloud backup failed (HTTP ${res.status})` };
    }
    return { ok: true, key: body.key };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Could not reach cloud backup base (offline).",
    };
  }
}

/** Downloads the latest encrypted `.nexusbackup` from your central R2 base and restores it. */
export async function restoreDesktopFromCloudBase(licenseIdOverride?: string): Promise<{
  tablesRestored: number;
  rowsRestored: number;
  assetsRestored: number;
  backupAt: string | null;
}> {
  const baseUrl = (env.NEXUS_LICENSE_SERVER_URL || "").replace(/\/+$/, "");
  if (!baseUrl) {
    throw new Error("Cloud backup server URL is not configured.");
  }
  const lic = getDesktopLicenseStatus();
  const licenseId = licenseIdOverride || lic?.licenseId;
  if (!licenseId) {
    throw new Error("License ID is required to restore from cloud backup.");
  }

  const res = await fetch(`${baseUrl}/v1/backup/latest?licenseId=${encodeURIComponent(licenseId)}`, {
    method: "GET",
    headers: {
      "X-License-Id": licenseId,
      "X-Machine-Id": getMachineId(),
    },
    signal: AbortSignal.timeout(30 * 60_000),
  });
  if (!res.ok) {
    let errMsg = `Could not download cloud backup (HTTP ${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody.error) errMsg = errBody.error;
    } catch {
      // ignore
    }
    throw new Error(errMsg);
  }

  const backupAt = res.headers.get("X-Backup-At");
  if (!res.body) throw new Error("The cloud backup was empty.");
  const restored = await restoreDesktopFromUpload(Readable.fromWeb(res.body as import("stream/web").ReadableStream));
  return { ...restored, backupAt };
}

/** Restores from a backup held in memory (small files and tests). */
export async function restoreDesktopFromArchive(archive: Buffer): ReturnType<typeof restoreDesktopFromFile> {
  return restoreDesktopFromUpload(Readable.from([archive]));
}

/** Restores the newest valid local `.nexusbackup` file (used by Electron auto-heal after DB corruption). */
export async function restoreNewestLocalBackup(): Promise<{
  filename: string;
  tablesRestored: number;
  rowsRestored: number;
  assetsRestored: number;
} | null> {
  const backups = listLocalBackups();
  for (const b of backups) {
    const file = resolveLocalBackup(b.filename);
    if (!file) continue;
    try {
      // A backup saved while the database was empty must never be chosen over one with the shop.
      if (!(await backupHasShop(file))) {
        console.error(`[restore] skipped ${b.filename}: it holds no shop.`);
        continue;
      }
      const res = await restoreDesktopFromFile(file);
      return { filename: b.filename, ...res };
    } catch (err) {
      // Try the next older backup; say why this one was skipped, for support.
      console.error(`[restore] skipped ${b.filename}:`, err);
    }
  }
  return null;
}

export function listLocalBackups(): Array<{ filename: string; sizeBytes: number; createdAt: string }> {
  const dir = getLocalBackupsDir();
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".nexusbackup"))
    .map((filename) => {
      const stat = fs.statSync(path.join(dir, filename));
      return {
        filename,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
