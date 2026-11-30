import fs from "fs";
import path from "path";
import { getDesktopDataDir } from "@/lib/storage/local-storage";

/**
 * Windows app: an extra copy of every backup in a folder the shop chooses (a USB drive,
 * another drive, or a Google Drive / OneDrive folder), so a failed PC does not take the
 * backups with it. The setting belongs to this PC, so it is kept in the data folder.
 */
export interface BackupCopyStatus {
  /** The folder the shop picked, or null when copies are off. */
  folder: string | null;
  /** Where the copies actually go: a "Nexus ERP backups" folder inside it. */
  target: string | null;
  lastCopyAt: string | null;
  lastCopyFile: string | null;
  /** Why the last copy failed (drive unplugged, no space…), or null. */
  lastError: string | null;
  lastErrorAt: string | null;
  /** Copies kept in the folder. */
  keep: number;
}

const KEEP_COPIES = 20;
const SUBFOLDER = "Nexus ERP backups";

const settingsPath = () => path.join(getDesktopDataDir(), "backup-copy.json");

function readSettings(): Omit<BackupCopyStatus, "target" | "keep"> {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath(), "utf8")) as Partial<BackupCopyStatus>;
    return {
      folder: typeof parsed.folder === "string" && parsed.folder ? parsed.folder : null,
      lastCopyAt: parsed.lastCopyAt ?? null,
      lastCopyFile: parsed.lastCopyFile ?? null,
      lastError: parsed.lastError ?? null,
      lastErrorAt: parsed.lastErrorAt ?? null,
    };
  } catch {
    return { folder: null, lastCopyAt: null, lastCopyFile: null, lastError: null, lastErrorAt: null };
  }
}

function writeSettings(data: Omit<BackupCopyStatus, "target" | "keep">): void {
  const file = settingsPath();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

export function getBackupCopyStatus(): BackupCopyStatus {
  const s = readSettings();
  return { ...s, target: s.folder ? path.join(s.folder, SUBFOLDER) : null, keep: KEEP_COPIES };
}

const sameOrInside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** Checks the folder can be used and saves it; null switches the copies off. */
export function setBackupCopyFolder(folder: string | null): BackupCopyStatus {
  const current = readSettings();
  if (folder === null || folder.trim() === "") {
    writeSettings({ ...current, folder: null, lastError: null, lastErrorAt: null });
    return getBackupCopyStatus();
  }
  const chosen = path.resolve(folder.trim());
  if (!path.isAbsolute(folder.trim())) throw new Error("Choose a full folder path, for example E:\\ or D:\\Backups.");
  if (!fs.existsSync(chosen) || !fs.statSync(chosen).isDirectory()) {
    throw new Error("This folder does not exist. Plug in the drive, or pick another folder.");
  }
  if (sameOrInside(chosen, getDesktopDataDir())) {
    throw new Error("Pick a folder outside Nexus ERP's own data folder, ideally on another drive.");
  }
  const target = path.join(chosen, SUBFOLDER);
  try {
    fs.mkdirSync(target, { recursive: true });
    const probe = path.join(target, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, "ok");
    fs.rmSync(probe, { force: true });
  } catch {
    throw new Error("Nexus ERP cannot save files in this folder. Pick another one.");
  }
  writeSettings({ ...current, folder: chosen, lastError: null, lastErrorAt: null });
  return getBackupCopyStatus();
}

/**
 * Copies one finished backup into the chosen folder and keeps the newest copies there.
 * It never throws: the backup on this PC is already safe, so a missing drive is only noted.
 */
export function copyBackupToChosenFolder(backupFile: string): { copied: boolean; error: string | null } {
  const s = readSettings();
  if (!s.folder) return { copied: false, error: null };
  const name = path.basename(backupFile);
  try {
    if (!fs.existsSync(s.folder)) {
      throw new Error(`The folder ${s.folder} is not there (is the drive plugged in?).`);
    }
    const target = path.join(s.folder, SUBFOLDER);
    fs.mkdirSync(target, { recursive: true });
    const part = path.join(target, `${name}.part`);
    fs.copyFileSync(backupFile, part);
    if (fs.statSync(part).size !== fs.statSync(backupFile).size) {
      fs.rmSync(part, { force: true });
      throw new Error("The copy came out incomplete (is the drive full?).");
    }
    fs.renameSync(part, path.join(target, name));

    // Keep the newest copies only, oldest removed first.
    const copies = fs
      .readdirSync(target)
      .filter((f) => f.endsWith(".nexusbackup"))
      .map((f) => ({ f, t: fs.statSync(path.join(target, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const old of copies.slice(KEEP_COPIES)) fs.rmSync(path.join(target, old.f), { force: true });

    writeSettings({ ...s, lastCopyAt: new Date().toISOString(), lastCopyFile: name, lastError: null, lastErrorAt: null });
    return { copied: true, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try {
      writeSettings({ ...s, lastError: message, lastErrorAt: new Date().toISOString() });
    } catch {
      // the note itself could not be saved; the backup on this PC is still fine
    }
    return { copied: false, error: message };
  }
}
