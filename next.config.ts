import type { NextConfig } from "next";

// Google sign-in reuses the ARS Power BI website's Firebase project (D-038).
// These four values identify the project; they are not secrets (Firebase
// ships them to every browser by design). They are hard-coded as a fallback
// because GoDaddy's Node.js hosting only injects env vars at runtime, not at
// build time, and NEXT_PUBLIC_* values must exist at build time to be
// inlined (lesson from D:\PBI New next.config.ts, 2026-09-10).
const FIREBASE_PUBLIC_CONFIG = {
  NEXT_PUBLIC_FIREBASE_API_KEY: process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? "AIzaSyC-tY0ZmZULxhW4Wvm4WwNL4tlkj3J2lLI",
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN:
    process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ?? "power-bi-dashboard-3b29f.firebaseapp.com",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "power-bi-dashboard-3b29f",
  NEXT_PUBLIC_FIREBASE_APP_ID: process.env.NEXT_PUBLIC_FIREBASE_APP_ID ?? "1:408485424707:web:e184fffb7a4e066c9e2ef6",
};

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // D-016: reveal nothing about the stack or the build.
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  // v1.92.2 (D-445): GoDaddy's build container caps the Node heap at ~1.5 GB
  // and `next build`'s own lint + type-check pass ran out of memory there
  // (FATAL ERROR: heap out of memory, worker SIGABRT on Update Preview).
  // Lint and types are not skipped: they are separate, required gates
  // (`npm run lint`, `npm run typecheck`) in CI before `npm run build` and
  // in every release check, so the build no longer repeats them.
  eslint: { ignoreDuringBuilds: true },
  typescript: { ignoreBuildErrors: true },
  env: FIREBASE_PUBLIC_CONFIG,
  // v1.129.1 (D-811): server-only libraries are loaded by Node at run time
  // instead of being bundled by webpack, which lowers the build's peak memory
  // (GoDaddy's build stopped at its ~1.5 GB heap again after v1.128/v1.129).
  // They are installed on the server (npm ci), so runtime behaviour is the same.
  // v1.131.0 (D-850): mammoth (Template Hub Word previews) is server-only too.
  serverExternalPackages: ["mysql2", "nodemailer", "web-push", "pdf-lib", "htmlparser2", "mammoth"],
  // Attachments (D-072; D-330: 10 files): up to 10 files of 10 MB in one
  // upload. The middleware limit must match, or big bodies would be cut short.
  experimental: {
    // v1.92.2 (D-445): lower webpack peak memory for GoDaddy's ~1.5 GB heap.
    webpackMemoryOptimizations: true,
    // v1.129.1 (D-811): keep each compiler (server, edge, client) in its own
    // short-lived worker. Next turns this off by default once a custom
    // `webpack` hook exists, so it is set explicitly.
    webpackBuildWorker: true,
    serverActions: { bodySizeLimit: "102mb" },
    middlewareClientMaxBodySize: "102mb",
  },
  // v1.89.0 (D-424): the Dashboards hub opens Utilisation. A server redirect
  // (307, query kept) instead of the page's redirect(), which ran after the
  // segment's loading boundary had streamed and so reached the browser as a
  // <meta http-equiv="refresh"> (axe meta-refresh in WebKit). The page's own
  // redirect stays as the fallback; Utilisation checks the area itself.
  // v1.129.1 (D-811): GoDaddy's build heap is ~1.5 GB. The client compile of
  // 200+ pages peaked above that. In production builds only: build fewer
  // modules at once (webpack's default is 100) and skip the persistent cache,
  // which keeps a second copy of the module graph in memory while it is
  // written. Dev builds are unchanged.
  webpack(config, { dev }) {
    if (!dev) {
      config.parallelism = 8;
      config.cache = false;
    }
    return config;
  },
  async redirects() {
    return [{ source: "/admin/insights/dashboards", destination: "/admin/insights/dashboards/utilisation", permanent: false }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // Firebase signInWithPopup needs window.opener to survive; GoDaddy's
          // default COOP header breaks it (Power BI site lesson).
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          // v1.128.0 (D-790): camera for our own pages only (IT Assets QR scanner).
          // v1.129.0 (D-810): voice dictation needs the microphone on ARS-CMS's own pages
          // (self) only; frames from other sites still get neither. Location stays off.
          { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=()" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
        ],
      },
      // D-251: the service worker is always checked for a new version.
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
};

export default nextConfig;
