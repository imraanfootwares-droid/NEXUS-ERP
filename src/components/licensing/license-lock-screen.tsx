"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  LockKeyhole,
  Phone,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import type { LicenseEvaluation } from "@/lib/licensing/types";

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export function LicenseLockScreen({
  initial,
  notice = null,
  hasAccount = true,
}: {
  initial: LicenseEvaluation;
  notice?: string | null;
  /** False on a new PC where no business has been created yet. */
  hasAccount?: boolean;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<LicenseEvaluation>(initial);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "error" | "ok"; text: string } | null>(null);

  const copyMachineCode = async () => {
    try {
      await navigator.clipboard.writeText(status.machineCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard error
    }
  };

  const handleRedeemOfflineCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/desktop/license", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "redeem", code: code.trim() }),
      });
      const data = (await res.json()) as { ok?: boolean; license?: LicenseEvaluation; error?: string };
      if (!res.ok || !data.ok) {
        setFeedback({ kind: "error", text: data.error || "Invalid unlock code." });
        return;
      }
      if (data.license) {
        setStatus(data.license);
        if (!data.license.locked) {
          setFeedback({
            kind: "ok",
            text: hasAccount ? "Unlocked! Opening your ERP workspace..." : "Key accepted. Now create your business on this PC...",
          });
          router.push(hasAccount ? "/dashboard" : "/signup");
          router.refresh();
          return;
        }
        setFeedback({ kind: "error", text: data.license.message });
      }
    } catch {
      setFeedback({ kind: "error", text: "Could not apply unlock code. Please try again." });
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshOnline = async () => {
    setSyncing(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/desktop/license", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync" }),
      });
      const data = (await res.json()) as { ok?: boolean; license?: LicenseEvaluation; error?: string };
      if (data.license) {
        setStatus(data.license);
        if (!data.license.locked) {
          setFeedback({ kind: "ok", text: "Payment confirmed! Opening your ERP workspace..." });
          router.push(hasAccount ? "/dashboard" : "/signup");
          router.refresh();
          return;
        }
      }
      setFeedback({
        kind: "error",
        text: data.error || "Still locked. If you are offline, enter the unlock/grace code from your administrator.",
      });
    } catch {
      setFeedback({
        kind: "error",
        text: "You appear to be offline. You can unlock right now by entering an offline code from your administrator.",
      });
    } finally {
      setSyncing(false);
    }
  };

  const isLocked = status.locked;
  const isNew = status.reason === "no_license";
  const heading = !isLocked
    ? "Manage Desktop License & Tier Code"
    : status.reason === "clock_tampered"
    ? "System Date/Time Issue Detected"
    : status.reason === "manual_block"
    ? "Workspace Paused by Administrator"
    : status.reason === "no_license"
    ? "Activate Nexus ERP"
    : "Payment Reminder — Workspace Locked";

  return (
    <div className={`spark-ui flex min-h-screen flex-col text-[#18181b] ${isLocked && !isNew ? "bg-[#fff5f5]" : "bg-zinc-50"}`}>
      {isNew ? null : isLocked ? (
        <div
          role="alert"
          className="flex items-center justify-center gap-2 bg-rose-600 px-4 py-2.5 text-center text-[13px] font-medium text-white"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Access is paused until payment is confirmed or a grace period is granted.
        </div>
      ) : (
        <div className="flex items-center justify-center gap-2 bg-emerald-700 px-4 py-2.5 text-center text-[13px] font-medium text-white">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          License is active ({status.tier.replace("_", " ").toUpperCase()}). Paste a renewal or tier upgrade code below anytime.
        </div>
      )}

      <main className="flex flex-1 items-center justify-center p-4">
        <div className={`w-full max-w-[500px] rounded-[18px] p-[3px] ${isNew ? "bg-zinc-200 shadow-xl" : isLocked ? "bg-rose-100 shadow-[0_24px_60px_-24px_rgba(225,29,72,.45)]" : "bg-emerald-100 shadow-xl"}`}>
          <div className="rounded-[15px] bg-white p-6">
            <div className="text-center">
              <span className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full text-white ${isNew ? "bg-zinc-900 shadow-[0_0_0_6px_#f4f4f5]" : isLocked ? "bg-rose-600 shadow-[0_0_0_6px_#ffe4e6]" : "bg-emerald-600 shadow-[0_0_0_6px_#d1fae5]"}`}>
                {isLocked ? <LockKeyhole className="h-5 w-5" /> : <KeyRound className="h-5 w-5" />}
              </span>
              <h1 className="mt-4 text-[20px] font-semibold tracking-tight">{heading}</h1>
              {status.shopName && (
                <p className="mt-0.5 text-[12.5px] font-medium text-[#71717a]">{status.shopName}</p>
              )}
              <p className="mt-2 text-[13.5px] leading-relaxed text-[#52525b]">
                {isNew ? "Create your account or sign in. The administrator approves it and the app unlocks by itself." : status.message}
              </p>
              {notice ? (
                <p role="status" className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] font-medium text-amber-900">{notice}</p>
              ) : null}
              {isNew ? (
                <div className="mt-4 flex gap-2">
                  <a href="/signup" className="flex-1 rounded-xl bg-zinc-900 px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-zinc-800">Create account</a>
                  <a href="/login" className="flex-1 rounded-xl border border-zinc-300 bg-white px-4 py-2.5 text-[13px] font-semibold text-zinc-800 hover:bg-zinc-50">Sign in</a>
                </div>
              ) : null}
            </div>

            {status.amountDue > 0 && (
              <div className="mt-4 rounded-xl bg-rose-50 px-4 py-3 text-center">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-rose-700">
                  Amount Due
                </p>
                <p className="mt-0.5 font-mono text-[28px] font-semibold tracking-[-0.04em] text-rose-700">
                  {inr(status.amountDue)}
                </p>
                {status.dueDate && (
                  <p className="mt-0.5 text-[12px] text-rose-600">
                    Due date: {new Date(status.dueDate).toLocaleDateString("en-IN")}
                  </p>
                )}
              </div>
            )}

            {/* Reassurance banner: zero data deletion */}
            <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-[12.5px] text-emerald-900">
              <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>
                <strong>Locking does not delete your data.</strong> Your bills, stock and customer
                records stay where they are. <a href="/legal/terms" className="underline">Terms</a>
              </span>
            </div>

            {/* Machine Code for WhatsApp / Phone */}
            <div className="mt-4 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                    Your PC Machine Code (send to Admin)
                  </p>
                  <p className="mt-0.5 font-mono text-[14px] font-semibold text-zinc-900">
                    {status.machineCode}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={copyMachineCode}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-[12px] font-medium text-zinc-800 hover:bg-zinc-100"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
              {status.contact && (
                <p className="mt-2 flex items-center gap-1.5 border-t border-zinc-200 pt-2 text-[12px] text-zinc-600">
                  <Phone className="h-3.5 w-3.5 text-zinc-500" />
                  Admin Contact: <strong className="text-zinc-900">{status.contact}</strong>
                </p>
              )}
            </div>

            {/* Offline Unlock / Grace Code Form */}
            <form onSubmit={handleRedeemOfflineCode} className="mt-4 space-y-2.5">
              <label className="block text-[12px] font-semibold text-zinc-700">
                No internet? Paste the activation key from your administrator
              </label>
              <textarea
                rows={3}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="Paste your NX1.... code from the administrator here (works 100% offline)"
                className="w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 font-mono text-[12px] text-zinc-900 placeholder:text-zinc-400 focus:border-rose-500 focus:outline-none"
              />
              <div className="flex flex-col gap-2 sm:flex-row">
                <button
                  type="submit"
                  disabled={busy || !code.trim()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
                >
                  <KeyRound className="h-4 w-4" />
                  {busy ? "Verifying..." : "Use activation key"}
                </button>
                <button
                  type="button"
                  onClick={handleRefreshOnline}
                  disabled={syncing}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-zinc-300 bg-white px-4 py-2.5 text-[13px] font-semibold text-zinc-800 hover:bg-zinc-50 disabled:opacity-50"
                >
                  <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
                  {syncing ? "Checking..." : "Check again"}
                </button>
              </div>
            </form>

            {feedback && (
              <p
                className={`mt-3 rounded-lg px-3 py-2 text-[12.5px] font-medium ${
                  feedback.kind === "ok"
                    ? "bg-emerald-50 text-emerald-800"
                    : "bg-rose-50 text-rose-700"
                }`}
              >
                {feedback.text}
              </p>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-center gap-4 border-t border-zinc-100 pt-3 text-center">
              {!isLocked && (
                <a
                  href="/dashboard"
                  className="text-[12px] font-semibold text-emerald-700 underline-offset-2 hover:underline"
                >
                  ← Back to Dashboard
                </a>
              )}
              <a
                href="/desktop-recovery"
                className="text-[12px] font-medium text-zinc-500 underline-offset-2 hover:text-zinc-900 hover:underline"
              >
                Setting up a new or repaired PC? Restore from backup →
              </a>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
