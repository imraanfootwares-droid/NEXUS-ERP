import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import vinext from "vinext";
import { kvDataAdapter } from "@vinext/cloudflare/cache/kv-data-adapter";
import { cloudflare } from "@cloudflare/vite-plugin";

const local = (file: string) => fileURLToPath(new URL(file, import.meta.url));

/**
 * The PDF library draws with its own React renderer, which needs the full React build.
 * On the server, "react" would otherwise resolve to the limited server-components build
 * and every bill PDF would fail on Cloudflare.
 */
function pdfNeedsFullReact(): Plugin {
  const fullReact = local("./node_modules/react/index.js");
  return {
    name: "nexus:pdf-needs-full-react",
    enforce: "pre",
    resolveId(source, importer) {
      return source === "react" && importer?.includes("/node_modules/@react-pdf/") ? fullReact : null;
    },
  };
}

/** Writes the layout engine's WebAssembly (stored as text inside the library) to a real file. */
function yogaWasmFile(): string {
  const source = fs.readFileSync(local("./node_modules/yoga-layout/dist/binaries/yoga-wasm-base64-esm.js"), "utf8");
  const encoded = source.match(/data:application\/octet-stream;base64,([A-Za-z0-9+/=]{1000,})/)?.[1];
  if (!encoded) throw new Error("Could not find the PDF layout engine inside yoga-layout.");
  const target = local("./node_modules/.nexus-cache/nexus-yoga.wasm");
  fs.mkdirSync(local("./node_modules/.nexus-cache/"), { recursive: true });
  fs.writeFileSync(target, Buffer.from(encoded, "base64"));
  return target;
}

export default defineConfig({
  resolve: {
    // Workers have no font folder to read: use the font loader that carries the built-in
    // Helvetica/Times/Courier metrics, with the matching build of the PDF engine.
    alias: [
      { find: /^@react-pdf\/font$/, replacement: local("./node_modules/@react-pdf/font/lib/index.browser.js") },
      { find: /^pdfkit$/, replacement: local("./node_modules/pdfkit/js/pdfkit.browser.mjs") },
      { find: /^yoga-layout\/load$/, replacement: local("./worker/pdf/yoga-load.js") },
      { find: /^nexus-yoga\.wasm$/, replacement: yogaWasmFile() },
    ],
  },
  plugins: [
    pdfNeedsFullReact(),
    vinext({
      cache: {
        data: kvDataAdapter(),
      },
    }),
    cloudflare({
      viteEnvironment: {
        name: "rsc",
        childEnvironments: ["ssr"],
      },
    }),
  ],
});
