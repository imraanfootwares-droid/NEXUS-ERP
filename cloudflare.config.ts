import { bindings, defineConfig, defineWorker, triggers } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: "app",
    entrypoint: "./worker/index.ts",
    compatibilityDate: "2026-11-26",
    compatibilityFlags: ["nodejs_compat"],
    // Automatic backup every 2 days at 20:30 UTC (2:00 AM in India).
    triggers: [triggers.scheduled({ schedule: "30 20 */2 * *" })],
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      VINEXT_KV_CACHE: bindings.kv({ id: "fb6c0601c08d4dd4afea20e3c02ccf40" }),
    },
  }),
});
