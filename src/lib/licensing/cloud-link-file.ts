import fs from "fs";
import path from "path";
import { atomicWriteFileSync } from "@/lib/fs/atomic";
import { getDesktopDataDir } from "@/lib/storage/local-storage";

/** The small file on the PC that remembers which web account this Windows app belongs to. */
export interface CloudLink {
  deviceToken: string;
  email: string;
  kycStatus: "pending" | "approved" | "rejected";
  contact: string | null;
  notice: string | null;
  lastCheckedAt: string | null;
}

function linkPath(): string {
  const dir = getDesktopDataDir();
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "cloud-link.json");
}

export function readCloudLink(): CloudLink | null {
  const base = linkPath();
  for (const candidate of [base, `${base}.bak`]) {
    if (!fs.existsSync(/*turbopackIgnore: true*/ candidate)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ candidate, "utf8")) as CloudLink;
      if (parsed && typeof parsed.deviceToken === "string") return parsed;
    } catch {
      // Corrupt primary file: try the backup copy.
    }
  }
  return null;
}

export function writeCloudLink(link: CloudLink): void {
  atomicWriteFileSync(linkPath(), JSON.stringify(link), { keepBackupCopy: true });
}
