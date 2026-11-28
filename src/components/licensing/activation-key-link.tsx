"use client";

import React, { useEffect, useState } from "react";
import { KeyRound } from "lucide-react";

/** Shown only inside the Windows app: the way in when the shop PC has no internet. */
export function ActivationKeyLink({ desktop, className }: { desktop?: boolean; className?: string }) {
  const [detected, setDetected] = useState(false);

  useEffect(() => {
    if (desktop !== undefined) return;
    let active = true;
    fetch("/api/public/support", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active) setDetected(Boolean(data?.desktop));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [desktop]);

  if (!(desktop ?? detected)) return null;
  return (
    // A full page load, so the activation screen reads the PC's current state.
    <a href="/license-lock?key=1" className={className ?? "as-link"} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <KeyRound size={14} /> No internet? Use an activation key
    </a>
  );
}
