import React from "react";
import Link from "next/link";
import { legalDocuments } from "@/lib/legal/documents";
import { LEGAL_EFFECTIVE_DATE, OPERATOR, PRODUCT_NAME, isLegalReady } from "@/lib/legal/operator";

/** Shared frame for every public legal page. */
export function LegalShell({ current, title, children }: { current?: string; title: string; children: React.ReactNode }) {
  const links = [
    ...legalDocuments().map((d) => ({ slug: d.slug, title: d.title })),
    { slug: "open-source", title: "Open-source software" },
  ];
  return (
    <div className="spark-ui min-h-screen bg-[#fafafa] text-[#18181b]">
      <header className="border-b border-[#ececee] bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3">
          {/* A plain link: the home page is a static file. */}
          <a href="/" className="text-[17px] font-semibold tracking-[-0.03em]">
            {PRODUCT_NAME}
          </a>
          <Link href="/login" className="text-xs font-medium text-[#55555b] hover:text-[#171717]">
            Sign in
          </Link>
        </div>
      </header>
      <div className="mx-auto grid max-w-5xl gap-6 px-4 py-6 md:grid-cols-[220px_minmax(0,1fr)]">
        <nav aria-label="Legal documents" className="h-max space-y-0.5 md:sticky md:top-4">
          {links.map((l) => (
            <Link
              key={l.slug}
              href={`/legal/${l.slug}`}
              aria-current={current === l.slug ? "page" : undefined}
              className={`block rounded-lg px-2.5 py-1.5 text-[13px] ${
                current === l.slug ? "bg-[#171717] font-medium text-white" : "text-[#55555b] hover:bg-[#f1f1f2]"
              }`}
            >
              {l.title}
            </Link>
          ))}
        </nav>
        <main className="min-w-0 rounded-[14px] border border-[#ececee] bg-white p-5 sm:p-8">
          <h1 className="text-[24px] font-semibold tracking-[-0.03em]">{title}</h1>
          {isLegalReady() ? <p className="mt-1 text-xs text-[#77777d]">Effective {LEGAL_EFFECTIVE_DATE}</p> : null}
          <div className="mt-6">{children}</div>
        </main>
      </div>
    </div>
  );
}

/** Shown instead of the text until the operator's details are filled in. */
export function LegalPending() {
  return (
    <p className="text-sm leading-relaxed text-[#55555b]">
      This document is being finalised and will appear here shortly.
      {OPERATOR.email ? ` For questions, write to ${OPERATOR.email}.` : ""}
    </p>
  );
}
