"use client";

import React from "react";

const DOCS = [
  { href: "/legal/terms", label: "Terms of Service" },
  { href: "/legal/privacy", label: "Privacy Policy" },
  { href: "/legal/refunds", label: "Refund Policy (no refunds)" },
];

/** The tick box that records agreement. It is never ticked in advance. */
export function ConsentCheckbox({
  checked,
  onChange,
  tone = "light",
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  tone?: "light" | "dark";
}) {
  const link = tone === "dark" ? "underline underline-offset-2 text-white" : "underline underline-offset-2 text-[#171717]";
  return (
    <label
      className={`flex cursor-pointer items-start gap-2 text-xs leading-relaxed ${
        tone === "dark" ? "text-zinc-300" : "text-[#3f3f46]"
      }`}
    >
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} required className="mt-0.5" />
      <span>
        I am authorised to act for this business and I agree to the{" "}
        {DOCS.map((d, i) => (
          <React.Fragment key={d.href}>
            {/* A new tab keeps what has been typed in the form. */}
            <a href={d.href} target="_blank" rel="noreferrer" className={link}>
              {d.label}
            </a>
            {i < DOCS.length - 2 ? ", " : i === DOCS.length - 2 ? " and " : ""}
          </React.Fragment>
        ))}
        , including the{" "}
        <a href="/legal/data-processing" target="_blank" rel="noreferrer" className={link}>
          Data Processing Terms
        </a>
        .
      </span>
    </label>
  );
}
