import React from "react";
import { notFound } from "next/navigation";
import { LegalPending, LegalShell } from "@/components/legal/legal-shell";
import { legalDocuments } from "@/lib/legal/documents";
import { isLegalReady } from "@/lib/legal/operator";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const doc = legalDocuments().find((d) => d.slug === slug);
  return { title: doc ? `${doc.title} — Nexus ERP` : "Legal — Nexus ERP" };
}

export default async function LegalDocumentPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const doc = legalDocuments().find((d) => d.slug === slug);
  if (!doc) notFound();

  return (
    <LegalShell current={doc.slug} title={doc.title}>
      {isLegalReady() ? (
        <div className="space-y-6">
          {doc.sections.map((section) => (
            <section key={section.heading} className="space-y-2">
              <h2 className="text-[15px] font-semibold">{section.heading}</h2>
              {section.blocks.map((block, i) =>
                typeof block === "string" ? (
                  <p key={i} className="text-sm leading-relaxed text-[#3f3f46]">
                    {block}
                  </p>
                ) : (
                  <ul key={i} className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-[#3f3f46]">
                    {block.list.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                )
              )}
            </section>
          ))}
        </div>
      ) : (
        <LegalPending />
      )}
    </LegalShell>
  );
}
