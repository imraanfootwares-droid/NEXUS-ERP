"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, CloudDownload, ShieldCheck, Upload } from "lucide-react";

export default function DesktopRecoveryPage() {
  return (
    <Suspense fallback={null}>
      <RecoveryView />
    </Suspense>
  );
}

function RecoveryView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const wasCorrupted = searchParams.get("corrupted") === "1";

  const [licenseId, setLicenseId] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [onlineBackups, setOnlineBackups] = useState(false);

  useEffect(() => {
    fetch("/api/desktop/backup", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { cloudConfigured?: boolean } | null) => setOnlineBackups(Boolean(data?.cloudConfigured)))
      .catch(() => undefined);
  }, []);

  const restoreCloud = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!licenseId.trim()) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/desktop/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "restore_cloud", licenseId: licenseId.trim() }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        tablesRestored?: number;
        rowsRestored?: number;
        assetsRestored?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setMsg({ kind: "error", text: data.error || "Could not restore from cloud base." });
        return;
      }
      setMsg({
        kind: "ok",
        text: `Recovered ${data.rowsRestored} rows (${data.tablesRestored} tables) and ${data.assetsRestored} images! Redirecting...`,
      });
      setTimeout(() => {
        router.push("/dashboard");
        router.refresh();
      }, 1400);
    } catch {
      setMsg({ kind: "error", text: "You appear to be offline. Use offline .nexusbackup file restore below." });
    } finally {
      setBusy(false);
    }
  };

  const restoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setMsg(null);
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
        assetsRestored?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setMsg({ kind: "error", text: data.error || "Invalid or corrupted backup file." });
        return;
      }
      setMsg({
        kind: "ok",
        text: `Recovered ${data.rowsRestored} rows (${data.tablesRestored} tables) and ${data.assetsRestored} images offline! Redirecting...`,
      });
      setTimeout(() => {
        router.push("/dashboard");
        router.refresh();
      }, 1400);
    } catch {
      setMsg({ kind: "error", text: "Failed to read backup file." });
    } finally {
      setBusy(false);
      e.target.value = "";
    }
  };

  return (
    <div className="spark-ui flex min-h-screen items-center justify-center bg-zinc-50 p-4 text-zinc-900">
      <div className="w-full max-w-[520px] rounded-2xl border border-zinc-200 bg-white p-6 shadow-xl">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-600 text-white">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-lg font-semibold">Nexus ERP — Backup &amp; Corruption Recovery</h1>
            <p className="text-xs text-zinc-500">
              Restore all bills, customers, inventory, ledger, and logos onto this PC.
            </p>
          </div>
        </div>

        {wasCorrupted && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            We detected a disk issue in the previous database folder, safely quarantined it, and initialized a clean database. Choose a backup below to restore your shop data.
          </div>
        )}

        {onlineBackups && (
          <form onSubmit={restoreCloud} className="mt-5 space-y-2.5 rounded-xl border border-zinc-200 bg-zinc-50 p-4">
            <h2 className="text-sm font-semibold text-zinc-900">Option 1: Restore from Cloud Base (Online)</h2>
            <p className="text-xs text-zinc-600">
              Ask your Super Admin to approve restore for your new PC, then enter your Shop License ID.
            </p>
            <input
              type="text"
              value={licenseId}
              onChange={(e) => setLicenseId(e.target.value)}
              placeholder="e.g. LIC-A1B2C3D4"
              className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 font-mono text-xs focus:border-emerald-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy || !licenseId.trim()}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <CloudDownload className="h-4 w-4" />
              {busy ? "Restoring..." : "Download & Restore from Cloud Base"}
            </button>
          </form>
        )}

        <div className="mt-4 space-y-2.5 rounded-xl border border-zinc-200 bg-zinc-50 p-4">
          <h2 className="text-sm font-semibold text-zinc-900">{onlineBackups ? "Option 2: " : ""}Restore from .nexusbackup File (100% Offline)</h2>
          <p className="text-xs text-zinc-600">
            Select a .nexusbackup file from a USB drive or received from your administrator via WhatsApp.
          </p>
          <label className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-zinc-900 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800">
            <Upload className="h-4 w-4" />
            {busy ? "Restoring..." : "Choose .nexusbackup File"}
            <input type="file" accept=".nexusbackup" className="hidden" onChange={restoreFile} disabled={busy} />
          </label>
        </div>

        {msg && (
          <p
            className={`mt-4 rounded-lg px-3 py-2 text-xs font-medium ${
              msg.kind === "ok" ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"
            }`}
          >
            {msg.text}
          </p>
        )}

        <div className="mt-5 text-center">
          <a
            href="/license-lock"
            className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 hover:text-zinc-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to License Activation
          </a>
        </div>
      </div>
    </div>
  );
}
