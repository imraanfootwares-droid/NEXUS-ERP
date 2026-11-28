import React from "react";
import Link from "next/link";
import { LegalPending, LegalShell } from "@/components/legal/legal-shell";
import { legalDocuments } from "@/lib/legal/documents";
import { isLegalReady } from "@/lib/legal/operator";

export const metadata = { title: "Legal — Nexus ERP" };

export default function LegalIndexPage() {
  return (
    <LegalShell title="Terms and policies">
      {isLegalReady() ? (
        <ul className="divide-y divide-[#f1f1f2]">
          {legalDocuments().map((d) => (
            <li key={d.slug} className="py-3">
              <Link href={`/legal/${d.slug}`} className="text-sm font-semibold underline-offset-2 hover:underline">
                {d.title}
              </Link>
              <p className="text-xs text-[#77777d]">{d.summary}</p>
            </li>
          ))}
        </ul>
      ) : (
        <LegalPending />
      )}
    </LegalShell>
  );
}
