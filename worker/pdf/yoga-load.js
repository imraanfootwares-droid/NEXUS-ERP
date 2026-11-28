/**
 * Cloudflare version of "yoga-layout/load", the layout engine behind bill PDFs.
 * Workers refuse to compile WebAssembly while running, so the engine is shipped
 * as a pre-compiled module and only started here. Wired up in vite.config.ts.
 */
import loadYogaImpl from "../../node_modules/yoga-layout/dist/binaries/yoga-wasm-base64-esm.js";
import wrapAssembly from "../../node_modules/yoga-layout/dist/src/wrapAssembly.js";
import yogaModule from "nexus-yoga.wasm";

export * from "../../node_modules/yoga-layout/dist/src/generated/YGEnums.js";

export async function loadYoga() {
  const engine = await loadYogaImpl({
    instantiateWasm(imports, done) {
      const instance = new WebAssembly.Instance(yogaModule, imports);
      done(instance);
      return instance.exports;
    },
  });
  return wrapAssembly(engine);
}
