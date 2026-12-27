import type { NextConfig } from "next";

import { skipsBuildTypecheck } from "./src/env/build";
import { legacyRouteRedirects } from "./src/lib/legacy-route-redirects";
import { buildImageOptimizerConfig } from "./src/lib/storage/image-optimizer-config";
import { SESSION_PAGE_DATA_SERVER_TIMING } from "./src/lib/performance/session-prefetch";

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: "/oauth/authorize",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          // Native consent POSTs need the browser to include its origin.
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        ],
      },
      {
        // Marks full page data for the session link. Next strips Flight headers before middleware
        // runs, so only a header rule, which matches the raw request, can tell it from a prefetch.
        source: "/w/:workspaceSlug/sessions/:sessionNumber([1-9]\\d*)",
        has: [
          { type: "header", key: "rsc", value: "1" },
          { type: "header", key: "next-router-state-tree" },
        ],
        missing: [
          { type: "header", key: "next-router-prefetch" },
          { type: "header", key: "next-router-segment-prefetch" },
        ],
        headers: [{ key: "Server-Timing", value: SESSION_PAGE_DATA_SERVER_TIMING }],
      },
    ];
  },
  images: buildImageOptimizerConfig(process.env.NEXT_PUBLIC_SUPABASE_URL),
  reactStrictMode: true,
  async redirects() {
    return [...legacyRouteRedirects];
  },
  serverExternalPackages: ["@cursor/sdk"],
  typescript: {
    // Only for CI jobs that build to run a browser suite: the required
    // lint-and-format and route-budgets jobs type-check the same commit.
    ignoreBuildErrors: skipsBuildTypecheck(),
    // Test files are checked by `pnpm typecheck`; including them here exhausts the build's heap.
    tsconfigPath: process.env.NODE_ENV === "production" ? "tsconfig.build.json" : "tsconfig.json",
  },
};

export default nextConfig;
