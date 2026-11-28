"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  LogOut,
  Phone,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import { ActivationKeyLink } from "@/components/licensing/activation-key-link";
import type { KycStatus } from "@/types/database";

export function KycPendingScreen({
  businessName,
  ownerName,
  ownerEmail,
  kycStatus,
  kycPhone,
  kycGstin,
  kycAddress,
  rejectionReason,
  contactLine,
  desktop = false,
}: {
  businessName: string;
  ownerName: string;
  ownerEmail: string | null;
  kycStatus: KycStatus;
  kycPhone: string | null;
  kycGstin: string | null;
  kycAddress: string | null;
  rejectionReason: string | null;
  contactLine: string | null;
  /** True inside the Windows app, where approval arrives from the web over the internet. */
  desktop?: boolean;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<KycStatus>(kycStatus);
  const [reason, setReason] = useState<string | null>(rejectionReason);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [phone, setPhone] = useState(kycPhone ?? "");
  const [gstin, setGstin] = useState(kycGstin ?? "");
  const [address, setAddress] = useState(kycAddress ?? "");
  const [resubmitting, setResubmitting] = useState(false);

  const checkStatus = useCallback(
    async (manual: boolean) => {
      if (manual) setChecking(true);
      try {
        const res = await fetch("/api/auth/kyc", { cache: "no-store" });
        if (!res.ok) {
          if (manual) toast.error("Could not check status right now.");
          return;
        }
        const data = (await res.json()) as {
          kycStatus?: KycStatus;
          rejectionReason?: string | null;
          blocked?: boolean;
          notice?: string | null;
        };
        setNotice(data.notice ?? null);
        if (data.blocked) {
          router.push("/license-lock");
          return;
        }
        if (data.kycStatus === "approved") {
          toast.success("You are approved! Opening Nexus ERP...");
          router.push("/dashboard");
          router.refresh();
          return;
        }
        if (data.kycStatus) setStatus(data.kycStatus);
        setReason(data.rejectionReason ?? null);
        if (manual) {
          if (data.notice) toast.error(data.notice);
          else
            toast.info(
              data.kycStatus === "rejected"
                ? "Please update your details — see the administrator's note."
                : "Still waiting for approval."
            );
        }
      } catch {
        if (manual) toast.error("Network error checking approval status.");
      } finally {
        if (manual) setChecking(false);
      }
    },
    [router]
  );

  // Check quietly while this screen is visible, so approval opens the app by itself.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void checkStatus(false);
    };
    const first = window.setTimeout(tick, 500);
    const timer = window.setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [checkStatus]);

  const handleResubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setResubmitting(true);
    try {
      const res = await fetch("/api/auth/kyc", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, gstin, address }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; message?: string };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Could not resubmit KYC.");
        return;
      }
      setStatus("pending");
      setReason(null);
      toast.success(data.message || "KYC details resubmitted for review.");
      router.refresh();
    } catch {
      toast.error("Network error while resubmitting KYC.");
    } finally {
      setResubmitting(false);
    }
  };

  const signOut = async () => {
    await fetch("/api/auth", { method: "DELETE" }).catch(() => undefined);
    router.push("/login");
    router.refresh();
  };

  const isRejected = status === "rejected";

  return (
    <div className={`spark-ui flex min-h-screen flex-col ${isRejected ? "bg-[#fff5f5]" : "bg-[#fafafa]"}`}>
      <div
        role="status"
        className={`flex items-center justify-center gap-2 px-4 py-2.5 text-center text-[13px] font-medium text-white ${
          isRejected ? "bg-rose-600" : "bg-amber-600"
        }`}
      >
        {isRejected ? <AlertTriangle className="h-4 w-4 shrink-0" /> : <Clock className="h-4 w-4 shrink-0" />}
        {isRejected
          ? "KYC Verification Rejected — please update your business details and resubmit."
          : "Account Verification (KYC) Pending — awaiting Super Admin approval before dashboard access."}
      </div>

      <main className="flex flex-1 items-center justify-center p-4">
        <div className="w-full max-w-[520px] rounded-[18px] border border-zinc-200 bg-white p-6 shadow-sm">
          <div className="text-center">
            <span
              className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full text-white ${
                isRejected ? "bg-rose-600" : "bg-amber-500"
              }`}
            >
              {isRejected ? <AlertTriangle className="h-5 w-5" /> : <ShieldCheck className="h-5 w-5" />}
            </span>
            <h1 className="mt-4 text-[20px] font-semibold tracking-tight text-zinc-900">
              {isRejected ? "KYC Needs Updates" : "Verification Under Review"}
            </h1>
            <p className="mt-1 text-[13px] text-zinc-600">
              {isRejected
                ? "Our administrator reviewed your signup and requested changes before activating your workspace."
                : `Thank you for registering ${businessName}. Once our Super Admin approves your KYC, your workspace will unlock immediately.`}
            </p>
          </div>

          {isRejected && reason ? (
            <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-[12.5px] text-rose-900">
              <p className="font-semibold">Administrator Note:</p>
              <p className="mt-1">{reason}</p>
            </div>
          ) : null}

          <div className="mt-4 rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 text-xs text-zinc-700 space-y-1.5">
            <div className="flex items-center gap-1.5 font-semibold text-zinc-900">
              <Building2 className="h-3.5 w-3.5" />
              Submitted Business KYC Details
            </div>
            <div>Business: <strong>{businessName}</strong></div>
            <div>Owner: <strong>{ownerName}</strong> ({ownerEmail ?? "—"})</div>
            <div>Phone / WhatsApp: <strong>{phone || "Not provided"}</strong></div>
            <div>GSTIN / Business ID: <strong>{gstin || "Not provided"}</strong></div>
            <div>Address / City: <strong>{address || "Not provided"}</strong></div>
          </div>

          {notice ? (
            <p role="status" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              {notice}
            </p>
          ) : desktop ? (
            <p className="mt-3 text-center text-[11.5px] text-zinc-500">
              Keep this PC connected to the internet. The app opens by itself once you are approved.
            </p>
          ) : null}
          {desktop ? (
            <p className="mt-2 text-center">
              <ActivationKeyLink desktop className="text-xs font-semibold text-zinc-700 underline underline-offset-2" />
            </p>
          ) : null}

          {contactLine ? (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-xs text-indigo-950">
              <Phone className="h-4 w-4 shrink-0 text-indigo-600" />
              <span>
                Need faster approval? Contact Admin: <strong>{contactLine}</strong>
              </span>
            </div>
          ) : null}

          {isRejected ? (
            <form onSubmit={handleResubmit} className="mt-4 space-y-3 border-t border-zinc-200 pt-4">
              <p className="text-xs font-semibold text-zinc-800">Update &amp; Resubmit KYC Details</p>
              <div>
                <label className="block text-[11px] font-semibold text-zinc-600 mb-1">
                  Owner Phone / WhatsApp *
                </label>
                <input
                  type="text"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-xs text-zinc-900"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-zinc-600 mb-1">
                  GSTIN / PAN / Shop Reg. No. (optional)
                </label>
                <input
                  type="text"
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value.toUpperCase())}
                  placeholder="27ABCDE1234F1Z5"
                  className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-xs font-mono text-zinc-900"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-zinc-600 mb-1">
                  Business Address / City *
                </label>
                <input
                  type="text"
                  required
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Shop address, City, State"
                  className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-xs text-zinc-900"
                />
              </div>
              <button
                type="submit"
                disabled={resubmitting}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4" />
                {resubmitting ? "Resubmitting..." : "Resubmit for KYC Approval"}
              </button>
            </form>
          ) : null}

          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => void checkStatus(true)}
              disabled={checking}
              className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`} />
              {checking ? "Checking..." : "Check Approval Status"}
            </button>
            <button
              type="button"
              onClick={() => void signOut()}
              className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-zinc-300 bg-white px-4 py-2.5 text-xs font-semibold text-zinc-700 hover:bg-zinc-50"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
