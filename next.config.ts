import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: process.env.BUILD_STANDALONE === "true" ? "standalone" : undefined,
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "**",
      },
    ],
  },
  serverExternalPackages: ["@react-pdf/renderer", "pg"],
  // The Windows app must never write into its program folder: page-cache files there had
  // paths too long for Windows, so the next installer could not replace the old version.
  // A very long bill or purchase must never be refused for its size on the shop's own PC.
  ...(process.env.BUILD_STANDALONE === "true"
    ? { experimental: { isrFlushToDisk: false, serverActions: { bodySizeLimit: "100mb" }, proxyClientMaxBodySize: "100mb" } }
    : { experimental: { serverActions: { bodySizeLimit: "4mb" } } }),
  // Never copy the signing key or old installers into the server bundle. Keep these
  // patterns specific: a broad one such as "src/**" also strips files out of libraries.
  // The Windows build (desktop/build-desktop.mjs) removes other top-level folders itself.
  outputFileTracingExcludes: {
    "/*": ["./.license-keys/**/*", "./dist-desktop/**/*"],
  },
  // The marketing home page is the static file in public/landing.html.
  async rewrites() {
    return { beforeFiles: [{ source: "/", destination: "/landing.html" }], afterFiles: [], fallback: [] };
  },
};

export default nextConfig;
