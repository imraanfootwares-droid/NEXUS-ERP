"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, Clock, KeyRound, RefreshCw, X } from "lucide-react";
import type { LicenseEvaluation } from "@/lib/licensing/types";

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export function LicenseBanner({ initial }: { initial: LicenseEvaluation }) {
  const [status, setStatus] = useState<LicenseEvaluation>(initial);
  const [dismissed, setDismissed] = useState(false);
  const [syncing, setSyncing] = useState(false);

  // Periodically re-check local license clock (and sync online when available)
  useEffect(() => {
    const checkLocal = async () => {
      try {
        const res = await fetch("/api/desktop/license", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { license?: LicenseEvaluation | null };
        if (data.license) {
          setStatus(data.license);
          if (data.license.locked) {
            window.location.reload();
          }
        }
      } catch {
        // ignore transient error
      }
    };

    const syncOnline = async () => {
      if (!navigator.onLine) return;
      try {
        const res = await fetch("/api/desktop/license", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "sync" }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as { license?: LicenseEvaluation | null };
        if (data.license) {
          setStatus(data.license);
          if (data.license.locked) {
            window.location.reload();
          }
        }
      } catch {
        // offline
      }
    };

    void syncOnline();
    const localTimer = window.setInterval(checkLocal, 60_000);
    const onlineTimer = window.setInterval(syncOnline, 30 * 60_000);
    window.addEventListener("online", syncOnline);
    return () => {
      window.clearInterval(localTimer);
      window.clearInterval(onlineTimer);
      window.removeEventListener("online", syncOnline);
    };
  }, []);

  if (status.state !== "REMINDER" && status.state !== "GRACE") {
    return null;
  }
  if (status.state === "REMINDER" && dismissed) {
    return null;
  }

  const isGrace = status.state === "GRACE";

  const handleRefresh = async () => {
    setSyncing(true);
    try {
      const res = await fetch("/api/desktop/license", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync" }),
      });
      const data = (await res.json()) as { license?: LicenseEvaluation | null };
      if (data.license) {
        setStatus(data.license);
        if (data.license.locked) window.location.reload();
      }
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div
      role="alert"
      className={`no-print flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-[13px] font-medium ${
        isGrace
          ? "bg-rose-600 text-white"
          : "border-b border-amber-200 bg-amber-50 text-amber-950"
      }`}
    >
      <div className="flex items-center gap-2">
        {isGrace ? (
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        ) : (
          <Clock className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
        )}
        <span>
          {isGrace ? (
            <>
              <strong>Payment Overdue ({inr(status.amountDue)}):</strong>{" "}
              {status.reason === "custom_grace"
                ? `Extended grace active (${status.graceHoursLeft ?? 1}h left).`
                : `2-day grace period active (${status.graceHoursLeft ?? 1}h left) — app will lock after grace ends.`}
            </>
          ) : (
            <>
              <strong>Upcoming Bill ({inr(status.amountDue)}):</strong> Due{" "}
              {status.dueDate ? new Date(status.dueDate).toLocaleDateString("en-IN") : "soon"}
              {status.daysUntilDue !== null ? ` (${status.daysUntilDue} day${status.daysUntilDue === 1 ? "" : "s"} left)` : ""}.{" "}
              Please pay on time to avoid interruption.
            </>
          )}
          {status.contact ? ` Contact: ${status.contact}` : ""}
        </span>
      </div>

      <div className="flex items-center gap-2">
        <a
          href="/license-lock"
          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px] font-semibold transition ${
            isGrace
              ? "bg-white/15 text-white hover:bg-white/25"
              : "bg-amber-200/80 text-amber-950 hover:bg-amber-300/80"
          }`}
        >
          <KeyRound className="h-3.5 w-3.5" />
          Enter Code
        </a>
        <button
          type="button"
          onClick={handleRefresh}
          disabled={syncing}
          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px] font-semibold transition ${
            isGrace
              ? "bg-white text-rose-700 hover:bg-rose-50"
              : "bg-amber-900 text-white hover:bg-amber-800"
          }`}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
          {syncing ? "Checking..." : "Refresh"}
        </button>
        {!isGrace && (
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss reminder"
            className="rounded p-1 text-amber-800 hover:bg-amber-200/60"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
