import React from "react";
import { LegalShell } from "@/components/legal/legal-shell";
import components from "@/lib/legal/third-party.json";

export const metadata = { title: "Open-source software — Nexus ERP" };

export default function OpenSourcePage() {
  return (
    <LegalShell current="open-source" title="Open-source software">
      <p className="text-sm leading-relaxed text-[#3f3f46]">
        Nexus ERP is built with the components below. Each belongs to its authors and is used under the licence shown.
        Full licence texts are published with each package at npmjs.com, and the Windows app also includes the Electron
        and Chromium notices in its installation folder. The embedded database is PostgreSQL, under the PostgreSQL
        Licence.
      </p>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[#ececee] text-[#77777d]">
              <th className="py-2 pr-3 font-medium">Component</th>
              <th className="py-2 pr-3 font-medium">Version</th>
              <th className="py-2 font-medium">Licence</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#f1f1f2]">
            {components.map((c) => (
              <tr key={`${c.name}@${c.version}`}>
                <td className="break-all py-1.5 pr-3 font-mono">{c.name}</td>
                <td className="py-1.5 pr-3 font-mono text-[#77777d]">{c.version}</td>
                <td className="py-1.5">{c.licence}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </LegalShell>
  );
}
