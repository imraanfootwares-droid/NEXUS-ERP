"use client";

import React from "react";
import { LogOut, Monitor, Phone } from "lucide-react";

export function WindowsAppOnlyScreen({
  businessName,
  contactLine,
}: {
  businessName: string;
  contactLine: string | null;
}) {
  const signOut = async () => {
    await fetch("/api/auth", { method: "DELETE" }).catch(() => undefined);
    window.location.href = "/login";
  };

  return (
    <div className="spark-ui flex min-h-screen items-center justify-center bg-[#fafafa] p-4">
      <div className="w-full max-w-[440px] rounded-[18px] border border-zinc-200 bg-white p-6 text-center shadow-sm">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#171717] text-white">
          <Monitor className="h-5 w-5" aria-hidden="true" />
        </span>
        <h1 className="mt-4">Open Nexus ERP on your PC</h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-[#55555b]">
          <strong>{businessName}</strong> is on the Windows app plan. Your billing and stock live on your shop PC,
          so please open the Nexus ERP app there and sign in with the same email and password.
        </p>
        {contactLine ? (
          <p className="mt-4 flex items-center justify-center gap-2 rounded-xl bg-[#f4f4f5] px-3.5 py-2.5 text-xs text-[#27272a]">
            <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Want the web app instead? {contactLine}</span>
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => void signOut()}
          className="mt-4 inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-white text-xs font-medium text-[#27272a] shadow-[0_0_0_1px_rgba(0,0,0,.1)] hover:bg-[#fafafa]"
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          Sign Out
        </button>
      </div>
    </div>
  );
}
