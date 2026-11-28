"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, LogOut, ShieldCheck } from "lucide-react";
import { acceptTermsAction } from "@/actions/legal";
import { ConsentCheckbox } from "@/components/legal/consent-checkbox";

/** Shown to a business owner who has not agreed to the current terms yet. */
export function TermsGate({ businessName }: { businessName: string }) {
  const router = useRouter();
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  return (
    <div className="spark-ui flex min-h-screen items-center justify-center bg-[#fafafa] p-4 text-[#18181b]">
      <form
        className="w-full max-w-md space-y-4 rounded-[16px] border border-[#ececee] bg-white p-6 shadow-xl"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!agreed) return;
          setBusy(true);
          setError("");
          try {
            const res = await acceptTermsAction();
            if (!res.ok) {
              setError(res.error);
              return;
            }
            router.refresh();
          } catch {
            setError("Could not save. Check your connection and try again.");
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#171717] text-white">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-[17px] font-semibold">Please accept our terms</h1>
            <p className="text-xs text-[#77777d]">{businessName}</p>
          </div>
        </div>
        <ConsentCheckbox checked={agreed} onChange={setAgreed} />
        {error ? (
          <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
            {error}
          </p>
        ) : null}
        <button
          type="submit"
          disabled={!agreed || busy}
          className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#171717] px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Agree and continue
        </button>
        <button
          type="button"
          onClick={async () => {
            await fetch("/api/auth?scope=tenant", { method: "DELETE" }).catch(() => undefined);
            router.push("/login");
            router.refresh();
          }}
          className="flex w-full cursor-pointer items-center justify-center gap-1.5 text-xs font-medium text-[#77777d] hover:text-[#171717]"
        >
          <LogOut className="h-3.5 w-3.5" /> Sign out
        </button>
      </form>
    </div>
  );
}
