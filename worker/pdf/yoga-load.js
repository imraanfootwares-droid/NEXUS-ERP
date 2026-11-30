/**
 * Cloudflare version of "yoga-layout/load", the layout engine behind bill PDFs.
 * Workers refuse to compile WebAssembly while running, so the engine is shipped
 * as a pre-compiled module and only started here. Wired up in vite.config.ts.
 */
import loadYogaImpl from "../../node_modules/yoga-layout/dist/binaries/yoga-wasm-base64-esm.js";
import wrapAssembly from "../../node_modules/yoga-layout/dist/src/wrapAssembly.js";
import yogaModule from "nexus-yoga.wasm";

export * from "../../node_modules/yoga-layout/dist/src/generated/YGEnums.js";

let ready = null;

async function start() {
  const engine = await loadYogaImpl({
    instantiateWasm(imports, done) {
      const instance = new WebAssembly.Instance(yogaModule, imports);
      done(instance);
      return instance.exports;
    },
  });
  ready = wrapAssembly(engine);
  return ready;
}

/**
 * The PDF library keeps whatever this returns for the life of the server. A real
 * promise would belong to the request that made it: if that request were stopped
 * half way, every later PDF would fail. So it gets an object that starts the work
 * again for whoever is waiting, until the engine is ready.
 */
export function loadYoga() {
  return {
    then(resolve, reject) {
      return (ready ? Promise.resolve(ready) : start()).then(resolve, reject);
    },
  };
}
