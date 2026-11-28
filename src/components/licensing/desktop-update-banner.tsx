"use client";

import React, { useEffect, useState } from "react";
import { Download, RefreshCw, Sparkles, X } from "lucide-react";
import { toast } from "sonner";

export interface DesktopUpdaterState {
  currentVersion: string;
  feedConfigured: boolean;
  status: "idle" | "checking" | "available" | "downloading" | "ready" | "up_to_date" | "error";
  availableVersion: string | null;
  releaseNotes: string;
  mandatory: boolean;
  isRollback?: boolean;
  progressPct: number;
  error: string | null;
  lastCheckedAt: string | null;
}

interface NexusDesktopBridge {
  isDesktop?: boolean;
  updates?: {
    getState: () => Promise<DesktopUpdaterState>;
    checkNow: () => Promise<DesktopUpdaterState>;
    downloadNow: () => Promise<DesktopUpdaterState>;
    installNow: () => Promise<{ ok: boolean; error?: string }>;
    onStateChange: (cb: (state: DesktopUpdaterState) => void) => () => void;
  };
}

function getBridge(): NexusDesktopBridge | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { nexusDesktop?: NexusDesktopBridge }).nexusDesktop ?? null;
}

export function DesktopUpdateBanner() {
  const [state, setState] = useState<DesktopUpdaterState | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    const bridge = getBridge();
    if (!bridge?.updates) return;
    bridge.updates.getState().then(setState).catch(() => undefined);
    return bridge.updates.onStateChange((next) => {
      setState(next);
      if (next.status === "ready") setDismissed(false);
    });
  }, []);

  if (!state) return null;
  if (state.status !== "downloading" && state.status !== "ready" && state.status !== "available") {
    return null;
  }
  if (dismissed && !state.mandatory) return null;

  const bridge = getBridge();

  const handleInstall = async () => {
    if (!bridge?.updates) return;
    setInstalling(true);
    try {
      const res = await bridge.updates.installNow();
      if (!res.ok) {
        toast.error(res.error || "The update could not be installed.");
        setInstalling(false);
      }
    } catch {
      toast.error("The update could not be installed. Please try again.");
      setInstalling(false);
    }
  };

  return (
    <div
      role="status"
      className="no-print flex flex-wrap items-center justify-between gap-3 border-b border-emerald-300 bg-emerald-950 px-4 py-2 text-[12.5px] text-white"
    >
      <div className="flex items-center gap-2">
        <Sparkles className="h-4 w-4 shrink-0 text-emerald-400" />
        {state.status === "downloading" ? (
          <span>
            Downloading <strong>Nexus ERP v{state.availableVersion}</strong> ({state.progressPct}%)...
          </span>
        ) : state.status === "ready" ? (
          <span>
            <strong>
              {state.isRollback ? `Rollback to v${state.availableVersion} Ready!` : `Update v${state.availableVersion} Ready!`}
            </strong>{" "}
            {state.releaseNotes ? `${state.releaseNotes} • ` : ""}
            Your data is automatically backed up before installing.
          </span>
        ) : (
          <span>
            New version <strong>v{state.availableVersion}</strong> is available.
          </span>
        )}
      </div>

      <div className="flex items-center gap-2">
        {state.status === "available" && (
          <button
            type="button"
            onClick={() => void bridge?.updates?.downloadNow()}
            className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-3 py-1 text-xs font-semibold text-emerald-950 hover:bg-emerald-400"
          >
            <Download className="h-3.5 w-3.5" /> Download Update
          </button>
        )}
        {state.status === "ready" && (
          <button
            type="button"
            disabled={installing}
            onClick={handleInstall}
            className="inline-flex items-center gap-1 rounded-md bg-emerald-400 px-3 py-1 text-xs font-semibold text-emerald-950 hover:bg-emerald-300 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${installing ? "animate-spin" : ""}`} />
            {installing ? "Backing up & Installing..." : "Restart & Install Now"}
          </button>
        )}
        {!state.mandatory && (
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Later"
            className="rounded p-1 text-emerald-200 hover:bg-emerald-900"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
