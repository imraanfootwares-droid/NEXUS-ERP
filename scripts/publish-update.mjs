/**
 * Releases a new Windows version to every installed shop.
 *
 *   1. npm run desktop:build:win          (after raising the version in desktop/package.json)
 *   2. Upload dist-desktop/Nexus ERP Setup <version>.exe to a public download address
 *      (for example a GitHub Release). The address must start with https://.
 *   3. npm run desktop:publish -- --url="<that address>" --notes="What changed"
 *   4. npm run deploy                     (puts public/updates/latest.json on the website)
 *
 * Installed apps read that file, check it was signed with your update key and that the
 * download matches it exactly, then offer "Restart & Install Now".
 * Add --mandatory to keep the update banner on screen until it is installed.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { signUpdateManifest, verifyUpdateManifest } = require("../desktop/updater.cjs");

const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => {
    const at = a.indexOf("=");
    return at > -1 ? [a.slice(2, at), a.slice(at + 1)] : [a.slice(2), "true"];
  })
);
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const root = path.resolve(import.meta.dirname, "..");
const version = args.version || JSON.parse(fs.readFileSync(path.join(root, "desktop/package.json"), "utf8")).version;
const exePath = args.file || path.join(root, "dist-desktop", `Nexus ERP Setup ${version}.exe`);
if (!fs.existsSync(exePath)) fail(`Installer not found at ${exePath}. Run \`npm run desktop:build:win\` first.`);
if (!/^https:\/\//.test(args.url || "")) {
  fail('Give the public download address of the installer: --url="https://.../Nexus ERP Setup ' + version + '.exe"');
}
const privatePath = path.join(root, ".license-keys/update-private.pem");
if (!fs.existsSync(privatePath)) fail("Missing .license-keys/update-private.pem. Build the app once to create it.");

const exe = fs.readFileSync(exePath);
const manifest = signUpdateManifest(
  {
    version,
    filename: `NexusERP-Setup-${version}.exe`,
    url: args.url,
    sha512: crypto.createHash("sha512").update(exe).digest("hex"),
    size: exe.length,
    releaseNotes: args.notes || `Nexus ERP ${version}`,
    mandatory: args.mandatory === "true",
    publishedAt: new Date().toISOString(),
  },
  fs.readFileSync(privatePath, "utf8")
);

// Check against the key built into the apps before anything is published.
const check = verifyUpdateManifest(manifest, fs.readFileSync(path.join(root, "desktop/update-public.pem"), "utf8"));
if (!check.ok) fail(`The signature does not match the key inside the app: ${check.error}`);

const out = path.join(root, "public/updates/latest.json");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + "\n");
console.log(`Signed release ${version} (${(exe.length / 1048576).toFixed(1)} MB) written to public/updates/latest.json`);
console.log("Check the download address opens in a browser, then run `npm run deploy` to send it to shops.");
