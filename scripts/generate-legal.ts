/**
 * Rebuilds the files that are made from the legal documents:
 *   docs/legal/Nexus-ERP-legal-documents.md  one file to read or give a lawyer
 *   desktop/license.txt                      shown by the Windows installer
 *   src/lib/legal/third-party.json           open-source components and licences
 *
 *   npx tsx scripts/generate-legal.ts
 */
import fs from "node:fs";
import path from "node:path";
import { ACCEPTED_SLUGS, legalDocuments, type LegalDocument } from "../src/lib/legal/documents";
import { LEGAL_EFFECTIVE_DATE, PRODUCT_NAME, isLegalReady } from "../src/lib/legal/operator";

const root = path.resolve(import.meta.dirname, "..");
const docs = legalDocuments();

function toText(doc: LegalDocument, markdown: boolean): string {
  const out = [markdown ? `## ${doc.title}` : doc.title.toUpperCase(), ""];
  for (const section of doc.sections) {
    out.push(markdown ? `### ${section.heading}` : section.heading, "");
    for (const block of section.blocks) {
      if (typeof block === "string") out.push(block, "");
      else out.push(...block.list.map((item) => `- ${item}`), "");
    }
  }
  return out.join("\n");
}

function write(file: string, content: string) {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
  console.log(`wrote ${file}`);
}

write(
  "docs/legal/Nexus-ERP-legal-documents.md",
  [
    `# ${PRODUCT_NAME} — legal documents`,
    "",
    `Effective date: ${LEGAL_EFFECTIVE_DATE}.${isLegalReady() ? "" : " DRAFT: the [bracketed] details are still blank."}`,
    "",
    ...docs.map((d) => toText(d, true)),
  ].join("\n")
);

// The installer shows plain text. A byte-order mark keeps non-English characters readable.
const licence = docs.filter((d) => d.slug === "windows-licence" || (ACCEPTED_SLUGS as readonly string[]).includes(d.slug));
const installerTerms = "desktop/license.txt";
if (isLegalReady()) {
  const plain = licence.map((d) => toText(d, false)).join("\n\n").replace(/\n/g, "\r\n");
  write(installerTerms, String.fromCharCode(0xfeff) + plain);
} else {
  // Never ship an installer that shows a contract with blanks in it.
  fs.rmSync(path.join(root, installerTerms), { force: true });
}

// Every package the shipped app depends on, with the licence it declares.
const KNOWN_LICENCES: Record<string, string> = { "png-js": "MIT" };
const seen = new Map<string, { name: string; version: string; licence: string }>();
function visit(name: string, from: string) {
  let dir = from;
  while (true) {
    const file = path.join(dir, "node_modules", name, "package.json");
    if (fs.existsSync(file)) {
      if (seen.has(file)) return;
      const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
      const declared =
        typeof pkg.license === "string"
          ? pkg.license
          : pkg.license?.type || (pkg.licenses ?? []).map((l: { type: string }) => l.type).join(" OR ");
      seen.set(file, {
        name: pkg.name,
        version: pkg.version,
        licence: declared || KNOWN_LICENCES[pkg.name] || "See package",
      });
      for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) visit(dep, path.dirname(file));
      return;
    }
    const up = path.dirname(dir);
    if (up === dir) return;
    dir = up;
  }
}
for (const base of [root, path.join(root, "desktop")]) {
  const pkg = JSON.parse(fs.readFileSync(path.join(base, "package.json"), "utf8"));
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) visit(dep, base);
}
// Electron is a build dependency of the desktop folder but is shipped to customers.
visit("electron", path.join(root, "desktop"));
const unique = [...new Map([...seen.values()].map((p) => [`${p.name}@${p.version}`, p])).values()];
unique.sort((a, b) => a.name.localeCompare(b.name));
write("src/lib/legal/third-party.json", JSON.stringify(unique, null, 1) + "\n");
