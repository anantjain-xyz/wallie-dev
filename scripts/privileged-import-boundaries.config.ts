import { privilegedAdminClientAllowlist } from "./privileged-admin-allowlist";
import type { PrivilegedImportBoundaryConfig } from "./verify-privileged-imports";

export const privilegedImportBoundaryConfig = {
  browserEntryPoints: ["src/lib/supabase/browser.ts"],
  exceptions: [],
  // Service-role (RLS-bypassing) Supabase access is an explicit allowlist:
  // the worker runtimes plus the exact module paths generated into
  // scripts/privileged-admin-allowlist.ts. Neither `import "server-only"` nor
  // being a route handler qualifies a module for it, so a new service-role
  // importer needs a reviewed allowlist entry. Stale entries fail the check.
  //
  // Server env and secret crypto still accept any route handler
  // (`privileged-route`) or module that imports "server-only"
  // (`server-service`). This is a direct-import restriction plus a
  // browser-reachability check: an ordinary server module that calls an
  // approved owner which itself imports a privileged module is not flagged.
  ownerRules: [
    {
      boundary: "worker-runtime",
      description: "native Cloudflare worker (cloudflare/**)",
      id: "cloudflare-worker",
      pathPrefix: "cloudflare/",
    },
    {
      boundary: "worker-runtime",
      description: "worker runtime (src/worker/**)",
      id: "worker",
      pathPrefix: "src/worker/",
    },
    {
      boundary: "next-route",
      description: "privileged Next.js route (src/app/**/route.ts)",
      id: "privileged-route",
      pathPrefix: "src/app/",
      pathSuffix: "/route.ts",
    },
    {
      boundary: "server-only-import",
      description: 'server service (direct import of "server-only")',
      id: "server-service",
    },
    {
      boundary: "explicit-allowlist",
      description:
        "explicitly allowlisted service-role owner (scripts/privileged-admin-allowlist.ts)",
      exactPaths: privilegedAdminClientAllowlist,
      id: "admin-client-allowlist",
    },
  ],
  privilegedModules: [
    {
      approvedOwnerIds: ["worker", "cloudflare-worker", "admin-client-allowlist"],
      description: "service-role Supabase client",
      path: "src/lib/supabase/admin.ts",
      remediation:
        'The service-role client bypasses Row Level Security, so `import "server-only"` and route handlers do not qualify. Use the RLS-scoped client (src/lib/supabase/server.ts) instead, or, if service-role access is truly required, add this module to scripts/privileged-admin-allowlist.ts (`pnpm check:privileged-imports --write-allowlist`) and get that entry reviewed.',
      requiresServerOnlyImport: true,
    },
    {
      approvedOwnerIds: ["worker", "cloudflare-worker", "privileged-route", "server-service"],
      description: "server environment",
      path: "src/env/server.ts",
      requiresServerOnlyImport: true,
    },
    {
      approvedOwnerIds: ["worker", "cloudflare-worker", "privileged-route", "server-service"],
      description: "workspace secret crypto",
      path: "src/lib/secrets/crypto.ts",
      requiresServerOnlyImport: true,
    },
  ],
  sourceRoots: ["src", "cloudflare"],
} satisfies PrivilegedImportBoundaryConfig;
