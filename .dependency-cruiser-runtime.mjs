// @ts-check
// Runtime reachability rules for the two worker entry points. See "Module
// layering" in AGENTS.md.
//
// These rules cruise the runtime graph: TypeScript first erases type-only
// imports, so a type import never makes a module reachable. They have no
// baseline. dependency-cruiser records a reachability violation against its
// entry module, so a baseline entry would silence the whole rule for that
// entry point. Keep them at zero violations instead.

import layering, { excludedFromGraph } from "./.dependency-cruiser.mjs";

/** @type {import('dependency-cruiser').IConfiguration} */
const config = {
  forbidden: [
    {
      name: "worker-no-next",
      severity: "error",
      comment:
        "The Node worker daemon (src/worker/index.ts) runs outside Next.js. Nothing it loads may import next/*.",
      from: { path: "^src/worker/index\\.ts$" },
      to: { path: "^node_modules/next/", reachable: true },
    },
    {
      name: "cloudflare-no-node-only",
      severity: "error",
      comment:
        "The Cloudflare worker (cloudflare/index.ts) runs on workerd. Nothing it loads may import Node-only filesystem or process modules.",
      from: { path: "^cloudflare/index\\.ts$" },
      to: { path: "^(node:)?(fs|fs/promises|child_process)$", reachable: true },
    },
  ],
  options: {
    ...layering.options,
    exclude: {
      path: [
        ...excludedFromGraph,
        // In-process sandbox test double: Node-only by design, and loaded only
        // through a dynamic import when WALLIE_SANDBOX_IMPL=fake.
        "^src/lib/sandbox/fake\\.ts$",
      ],
    },
    tsPreCompilationDeps: false,
  },
};

export default config;
