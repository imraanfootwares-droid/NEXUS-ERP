"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CloudUpload,
  Copy,
  Download,
  FolderOpen,
  HardDrive,
  KeyRound,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import type { LicenseEvaluation } from "@/lib/licensing/types";

interface BackupCopyStatus {
  folder: string | null;
  target: string | null;
  lastCopyAt: string | null;
  lastCopyFile: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  keep: number;
}

type DesktopBridge = {
  chooseBackupFolder?: () => Promise<{ ok: boolean; folder?: string; canceled?: boolean }>;
  openFolder?: (folder: string) => Promise<{ ok: boolean }>;
};
const desktopBridge = () => (window as unknown as { nexusDesktop?: DesktopBridge }).nexusDesktop;

interface LocalBackupItem {
  filename: string;
  sizeBytes: number;
  createdAt: string;
}

export function DesktopBackupPanel() {
  const [isDesktop, setIsDesktop] = useState(false);
  const [license, setLicense] = useState<LicenseEvaluation | null>(null);
  const [backups, setBackups] = useState<LocalBackupItem[]>([]);
  const [cloudConfigured, setCloudConfigured] = useState(false);
  const [storage, setStorage] = useState<{ folder: string; backupCount: number; backupBytes: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copies, setCopies] = useState<BackupCopyStatus | null>(null);
  const [typedFolder, setTypedFolder] = useState("");

  const fetchPanelState = useCallback(async () => {
    const licRes = await fetch("/api/desktop/license", { cache: "no-store" });
    if (!licRes.ok) return null;
    const licData = (await licRes.json()) as { desktop?: boolean; license?: LicenseEvaluation | null };
    if (!licData.desktop) return null;

    let backupsList: LocalBackupItem[] = [];
    let isCloud = false;
    let place: { folder: string; backupCount: number; backupBytes: number } | null = null;
    let copyStatus: BackupCopyStatus | null = null;
    const bkpRes = await fetch("/api/desktop/backup", { cache: "no-store" });
    if (bkpRes.ok) {
      const bkpData = (await bkpRes.json()) as {
        backups?: LocalBackupItem[];
        cloudConfigured?: boolean;
        dataFolder?: string;
        backupsBytes?: number;
        copies?: BackupCopyStatus;
      };
      copyStatus = bkpData.copies ?? null;
      backupsList = bkpData.backups ?? [];
      isCloud = Boolean(bkpData.cloudConfigured);
      if (bkpData.dataFolder) {
        place = { folder: bkpData.dataFolder, backupCount: backupsList.length, backupBytes: bkpData.backupsBytes ?? 0 };
      }
    }
    return { license: licData.license ?? null, backups: backupsList, cloudConfigured: isCloud, storage: place, copies: copyStatus };
  }, []);

  const load = useCallback(async () => {
    try {
      const data = await fetchPanelState();
      if (!data) return;
      setIsDesktop(true);
      setLicense(data.license);
      setBackups(data.backups);
      setCloudConfigured(data.cloudConfigured);
      setStorage(data.storage);
      setCopies(data.copies);
    } catch {
      // not in desktop mode
    }
  }, [fetchPanelState]);

  useEffect(() => {
    let active = true;
    fetchPanelState()
      .then((data) => {
        if (!active || !data) return;
        setIsDesktop(true);
        setLicense(data.license);
        setBackups(data.backups);
        setCloudConfigured(data.cloudConfigured);
        setStorage(data.storage);
        setCopies(data.copies);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [fetchPanelState]);

  if (!isDesktop) return null;

  const runBackup = async (action: "backup_local" | "backup_cloud") => {
    setBusy(action);
    try {
      const res = await fetch("/api/desktop/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        filename?: string;
        localFilename?: string;
        rowCount?: number;
        cloudUploaded?: boolean;
        cloudError?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Backup failed.");
        return;
      }
      if (action === "backup_cloud") {
        if (data.cloudUploaded) {
          toast.success(`Encrypted backup saved locally & uploaded to cloud base (${data.rowCount ?? 0} rows).`);
        } else {
          toast.warning(`Saved locally (${data.localFilename}). Cloud upload skipped: ${data.cloudError || "offline"}`);
        }
      } else {
        toast.success(`Encrypted local backup saved (${data.filename}, ${data.rowCount ?? 0} rows).`);
      }
      await load();
    } finally {
      setBusy(null);
    }
  };

  const copyAction = async (body: Record<string, unknown>, busyKey: string) => {
    setBusy(busyKey);
    try {
      const res = await fetch("/api/desktop/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string | null; copies?: BackupCopyStatus };
      if (data.copies) setCopies(data.copies);
      return { ok: res.ok && Boolean(data.ok), error: data.error ?? null };
    } catch {
      return { ok: false, error: "Could not reach Nexus ERP. Please try again." };
    } finally {
      setBusy(null);
    }
  };

  const saveFolder = async (folder: string) => {
    const res = await copyAction({ action: "set_copy_folder", folder }, "copy_folder");
    if (!res.ok) {
      toast.error(res.error || "That folder cannot be used.");
      return;
    }
    toast.success("Folder saved. Making a backup and copying it there…");
    const first = await copyAction({ action: "copy_now" }, "copy_now");
    if (first.ok) toast.success("Backup copied. Every backup from now on is copied there too.");
    else toast.error(first.error || "The backup was saved on this PC but could not be copied.");
    await load();
  };

  const chooseFolder = async () => {
    const bridge = desktopBridge();
    if (!bridge?.chooseBackupFolder) {
      if (!typedFolder.trim()) {
        toast.info("Type the folder path below (for example E:\\ or D:\\Backups), then press Use this folder.");
        return;
      }
      await saveFolder(typedFolder.trim());
      return;
    }
    const picked = await bridge.chooseBackupFolder();
    if (picked.ok && picked.folder) await saveFolder(picked.folder);
  };

  const restoreFromFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!window.confirm(`Restore your entire ERP database from "${file.name}"? Current data will be replaced with the backup snapshot.`)) {
      e.target.value = "";
      return;
    }
    setBusy("restore_file");
    try {
      const res = await fetch("/api/desktop/backup", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: file,
      });
      const data = (await res.json()) as {
        ok?: boolean;
        tablesRestored?: number;
        rowsRestored?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Restore failed.");
        return;
      }
      toast.success(`Restored ${data.rowsRestored} rows across ${data.tablesRestored} tables! Reloading...`);
      setTimeout(() => window.location.reload(), 1200);
    } catch {
      toast.error("The restore reply did not arrive. Wait a few minutes, reopen the app and check your data.");
    } finally {
      setBusy(null);
      e.target.value = "";
    }
  };

  const restoreFromCloud = async () => {
    if (!window.confirm("Download your latest encrypted backup from the cloud base and restore it onto this PC?")) {
      return;
    }
    setBusy("restore_cloud");
    try {
      const res = await fetch("/api/desktop/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "restore_cloud" }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        rowsRestored?: number;
        tablesRestored?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Cloud restore failed.");
        return;
      }
      toast.success(`Restored ${data.rowsRestored} rows across ${data.tablesRestored} tables from cloud base! Reloading...`);
      setTimeout(() => window.location.reload(), 1200);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-emerald-700" />
          <div>
            <h4 className="text-sm font-semibold text-zinc-900">
              Desktop Offline License &amp; Corrupt-Proof Backups
            </h4>
            <p className="text-xs text-zinc-600">
              All ERP data is stored locally with crash-safe checksums and AES-256 encrypted .nexusbackup snapshots.
            </p>
          </div>
        </div>
        {license && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-md bg-white px-2.5 py-1 font-mono font-semibold text-zinc-800 ring-1 ring-zinc-200">
              {license.machineCode}
            </span>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(license.machineCode).catch(() => undefined);
                toast.success("Machine Code copied.");
              }}
              className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 font-medium text-zinc-700 ring-1 ring-zinc-200 hover:bg-zinc-50"
            >
              <Copy className="h-3.5 w-3.5" /> Copy ID
            </button>
            <a
              href="/license-lock"
              className="inline-flex items-center gap-1 rounded-md bg-zinc-900 px-2.5 py-1 font-medium text-white hover:bg-zinc-800"
            >
              <KeyRound className="h-3.5 w-3.5" /> License / Code
            </a>
          </div>
        )}
      </div>

      {license && (
        <div className="grid gap-2 rounded-lg bg-white p-3 text-xs ring-1 ring-zinc-200 sm:grid-cols-4">
          <div>
            <p className="text-zinc-500">License Status</p>
            <p className="mt-0.5 font-semibold text-zinc-900">{license.state}</p>
          </div>
          <div>
            <p className="text-zinc-500">Plan Tier (Super Admin)</p>
            <p className="mt-0.5 font-semibold uppercase text-emerald-700">
              {license.tier.replace("_", " ")}
            </p>
          </div>
          <div>
            <p className="text-zinc-500">Next Due Date</p>
            <p className="mt-0.5 font-semibold text-zinc-900">
              {license.dueDate ? new Date(license.dueDate).toLocaleDateString("en-IN") : "Active"}
            </p>
          </div>
          <div>
            <p className="text-zinc-500">Bill Amount</p>
            <p className="mt-0.5 font-semibold text-zinc-900">
              {license.amountDue > 0 ? `₹${license.amountDue.toLocaleString("en-IN")}` : "Paid"}
            </p>
          </div>
        </div>
      )}

      {storage && (
        <div className="space-y-1.5 rounded-lg bg-white p-3 text-xs ring-1 ring-zinc-200">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-zinc-900">Your data is saved on this PC</p>
            <button
              type="button"
              onClick={async () => {
                const bridge = (window as unknown as { nexusDesktop?: { openDataFolder?: () => Promise<{ ok: boolean }> } })
                  .nexusDesktop;
                const res = await bridge?.openDataFolder?.();
                if (!res?.ok) toast.info(`Open this folder in File Explorer: ${storage.folder}`);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 font-medium text-zinc-800 hover:bg-zinc-50"
            >
              <FolderOpen className="h-3.5 w-3.5" /> Open folder
            </button>
          </div>
          <p className="break-all font-mono text-zinc-700">{storage.folder}</p>
          <p className="text-zinc-500">
            Bills, stock, customers, photos and backups stay in this folder. The Nexus ERP website keeps only your
            account details (business name, contact and plan) and, if you publish one, a copy of your online
            catalogue. {storage.backupCount} backup
            {storage.backupCount === 1 ? "" : "s"} use {(storage.backupBytes / (1024 * 1024)).toFixed(1)} MB. Copy a backup
            to a USB drive now and then, in case this PC fails.
          </p>
        </div>
      )}

      {copies && (
        <div className="space-y-2 rounded-lg bg-white p-3 text-xs ring-1 ring-zinc-200">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-semibold text-zinc-900">Extra copy of every backup</p>
              <p className="text-zinc-500">
                Pick a USB drive, another drive (D:) or a Google Drive / OneDrive folder. Every backup is also saved
                there, automatic ones too, so a broken PC does not take your backups with it.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void chooseFolder()}
                className="inline-flex items-center gap-1 rounded-md bg-zinc-900 px-2.5 py-1.5 font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
              >
                <FolderOpen className="h-3.5 w-3.5" /> {copies.folder ? "Change folder" : "Choose folder"}
              </button>
              {copies.folder && (
                <>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={async () => {
                      const res = await copyAction({ action: "copy_now" }, "copy_now");
                      if (res.ok) toast.success("A fresh backup was copied to your folder.");
                      else toast.error(res.error || "The backup was saved on this PC but could not be copied.");
                      await load();
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50"
                  >
                    <Copy className="h-3.5 w-3.5" /> {busy === "copy_now" ? "Copying…" : "Copy now"}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const opened = copies.target ? await desktopBridge()?.openFolder?.(copies.target) : undefined;
                      if (!opened?.ok) toast.info(`Open this folder in File Explorer: ${copies.target}`);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-medium text-zinc-800 hover:bg-zinc-50"
                  >
                    Open
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={async () => {
                      if (!confirm("Stop copying backups to this folder? Copies already there stay.")) return;
                      const res = await copyAction({ action: "set_copy_folder", folder: null }, "copy_folder");
                      if (res.ok) toast.success("Backups are no longer copied. They are still saved on this PC.");
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 font-medium text-zinc-600 hover:bg-zinc-50 disabled:opacity-50"
                  >
                    Stop copying
                  </button>
                </>
              )}
            </div>
          </div>

          {!desktopBridge()?.chooseBackupFolder && (
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                value={typedFolder}
                onChange={(e) => setTypedFolder(e.target.value)}
                placeholder="Folder path, e.g. E:\ or D:\Backups"
                aria-label="Backup copy folder path"
                className="h-8 min-w-[220px] flex-1 rounded-md border border-zinc-300 bg-white px-2 font-mono"
              />
              <button
                type="button"
                disabled={Boolean(busy) || !typedFolder.trim()}
                onClick={() => void saveFolder(typedFolder.trim())}
                className="h-8 rounded-md border border-zinc-300 bg-white px-2.5 font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50"
              >
                Use this folder
              </button>
            </div>
          )}

          {copies.folder ? (
            <div className="space-y-0.5">
              <p className="break-all font-mono text-zinc-700">{copies.target}</p>
              {copies.lastError && (!copies.lastCopyAt || (copies.lastErrorAt ?? "") > copies.lastCopyAt) ? (
                <p className="rounded-md bg-amber-50 px-2 py-1 text-amber-800">
                  Last copy failed{copies.lastErrorAt ? ` (${new Date(copies.lastErrorAt).toLocaleString("en-IN")})` : ""}:{" "}
                  {copies.lastError} Your backups are still saved on this PC.
                </p>
              ) : copies.lastCopyAt ? (
                <p className="text-emerald-700">
                  Last copied {new Date(copies.lastCopyAt).toLocaleString("en-IN")}. The newest {copies.keep} copies are kept there.
                </p>
              ) : (
                <p className="text-zinc-500">No copy yet — press Copy now.</p>
              )}
            </div>
          ) : (
            <p className="text-zinc-500">Off — backups are saved on this PC only.</p>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => runBackup("backup_local")}
          className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
        >
          <HardDrive className="h-3.5 w-3.5" />
          {busy === "backup_local" ? "Saving..." : "Backup to PC Now (Offline)"}
        </button>

        {cloudConfigured && (
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => runBackup("backup_cloud")}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
          >
            <CloudUpload className="h-3.5 w-3.5" />
            {busy === "backup_cloud" ? "Uploading..." : "Backup to Cloud Base"}
          </button>
        )}

        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-semibold text-zinc-800 hover:bg-zinc-50">
          <Upload className="h-3.5 w-3.5" />
          {busy === "restore_file" ? "Restoring..." : "Restore from .nexusbackup File"}
          <input type="file" accept=".nexusbackup" className="hidden" onChange={restoreFromFile} disabled={Boolean(busy)} />
        </label>

        {cloudConfigured && (
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={restoreFromCloud}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {busy === "restore_cloud" ? "Restoring..." : "Restore from Cloud Base"}
          </button>
        )}

        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={async () => {
            const bridge = (window as unknown as {
              nexusDesktop?: {
                updates?: {
                  checkNow: () => Promise<{ status: string; availableVersion?: string | null; error?: string | null; currentVersion?: string }>;
                };
              };
            }).nexusDesktop;
            if (!bridge?.updates) {
              toast.info("Open inside the installed Nexus ERP Windows desktop app to check for updates.");
              return;
            }
            setBusy("update_check");
            try {
              const res = await bridge.updates.checkNow();
              if (res.status === "ready") {
                toast.success(`Update v${res.availableVersion} downloaded and ready to install!`);
              } else if (res.status === "up_to_date") {
                toast.success(`You are on the latest version (v${res.currentVersion}).`);
              } else if (res.status === "error") {
                toast.error(res.error || "Update check failed.");
              }
            } finally {
              setBusy(null);
            }
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-white px-3 py-2 text-xs font-semibold text-sky-900 hover:bg-sky-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy === "update_check" ? "animate-spin" : ""}`} />
          {busy === "update_check" ? "Checking..." : "Check for App Updates"}
        </button>

        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void load()}
          className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {backups.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-zinc-700">Recent Local Encrypted Backups (copy to USB anytime)</p>
          <div className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white">
            {backups.slice(0, 6).map((b) => (
              <div key={b.filename} className="flex items-center justify-between px-3 py-2 text-xs">
                <div>
                  <p className="font-mono font-medium text-zinc-900">{b.filename}</p>
                  <p className="text-zinc-500">
                    {new Date(b.createdAt).toLocaleString("en-IN")} • {(b.sizeBytes / 1024).toFixed(1)} KB
                  </p>
                </div>
                <a
                  href={`/api/desktop/backup?download=${encodeURIComponent(b.filename)}`}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 font-medium text-zinc-800 hover:bg-zinc-50"
                >
                  <Download className="h-3.5 w-3.5" /> Save Copy
                </a>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Offline vs. Wi-Fi Feature Guide */}
      <div className="grid gap-2.5 rounded-lg border border-zinc-200 bg-white p-3 text-xs sm:grid-cols-2">
        <div>
          <p className="font-semibold text-emerald-800">Works 100% Offline (No Wi-Fi Needed)</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-zinc-600">
            <li>GST Billing, POS, Bill Preview, Print &amp; PDF Download</li>
            <li>Products, Stock Matrix, Photos, Returns &amp; Exchanges</li>
            <li>Customers, Suppliers, Manual Purchase Bills &amp; Expenses</li>
            <li>Multiple Branches / Godowns tracked on this PC &amp; Transfers</li>
            <li>Reports, Excel / PDF Exports &amp; Branded PDF Catalogue</li>
            <li>Local .nexusbackup files &amp; Offline Super Admin Codes</li>
          </ul>
        </div>
        <div>
          <p className="font-semibold text-amber-800">Requires Wi-Fi / Internet</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-zinc-600">
            <li>Automatic app updates</li>
            <li>Online License Refresh (optional — offline codes always work)</li>
            <li>AI Physical Bill Scanner (uses external vision AI API)</li>
            <li>Sending PDFs / Catalogues on WhatsApp</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
