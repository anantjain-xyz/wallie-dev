// @ts-check
// Module layering rules over the import graph, type-only imports included.
// The runtime reachability rules live in .dependency-cruiser-runtime.mjs.
// See "Module layering" in AGENTS.md and the dependency direction in
// docs/architecture/architecture.md.
//
// `pnpm check:deps` fails on any violation that is not in
// .dependency-cruiser-known-violations.json. That baseline freezes the debt
// that existed when these rules were introduced and must only shrink: fix new
// violations instead of regenerating the baseline to hide them.

/** @param {string[]} names npm package names */
const npmPackage = (names) => `^node_modules/(${names.join("|")})/`;

// Provider SDKs stay behind their adapters (architecture.md, dependency rule 5).
const sdkAdapters = [
  "^src/lib/sandbox/(e2b|daytona|vercel)\\.ts$",
  "^src/lib/vercel-sandbox/",
  "^src/lib/cursor/",
];

// Tests may import across layers to set up fixtures, and the generated
// database types are a leaf projection of the schema. Neither is part of the
// module graph these rules protect.
export const excludedFromGraph = [
  "\\.(test|spec)\\.(ts|tsx|mts)$",
  "^cloudflare/tests/",
  "^cloudflare/vitest\\.config\\.mts$",
  "^src/lib/supabase/database\\.types\\.ts$",
];

/** @type {import('dependency-cruiser').IConfiguration} */
const config = {
  forbidden: [
    {
      name: "lib-not-to-upper-layers",
      severity: "error",
      comment:
        "src/lib is the domain/service layer. It must not import feature UI, shared components, the route edge, or the worker daemon.",
      from: { path: "^src/lib/" },
      to: { path: "^src/(features|components|app|worker)/" },
    },
    {
      name: "features-components-not-to-app",
      severity: "error",
      comment:
        "src/features and src/components must not import the route edge (src/app). Move shared contracts down into src/lib.",
      from: { path: "^src/(features|components)/" },
      to: { path: "^src/app/" },
    },
    {
      name: "no-circular",
      severity: "error",
      comment:
        "Runtime import cycles make module initialization order fragile. Cycles that pass through a type-only import are allowed.",
      from: {},
      to: {
        circular: true,
        viaOnly: { dependencyTypesNot: ["type-only"] },
      },
    },
    {
      name: "sdk-adapters-only",
      severity: "error",
      comment:
        "Provider SDKs (e2b, @daytona/sdk, @vercel/sandbox, @cursor/sdk) may only be imported from their adapters.",
      from: { pathNot: sdkAdapters },
      to: { path: npmPackage(["e2b", "@daytona/sdk", "@vercel/sandbox", "@cursor/sdk"]) },
    },
    {
      name: "no-dev-dependencies-at-runtime",
      severity: "error",
      comment:
        "The container images install production dependencies only (pnpm install --prod). A package that src or cloudflare imports at run time must be declared in dependencies.",
      from: { pathNot: "\\.fixtures\\.(ts|tsx)$" },
      to: {
        // An undeclared package does not resolve from here, so its only type is
        // "unknown", even in a type-only import.
        dependencyTypes: ["npm-dev", "npm-no-pkg", "npm-unknown", "unknown"],
        dependencyTypesNot: ["type-only", "type-import"],
        // workerd provides these modules.
        pathNot: "^cloudflare:",
      },
    },
  ],
  options: {
    // Third-party internals are not part of our layering.
    doNotFollow: { path: "^node_modules/" },
    exclude: { path: excludedFromGraph },
    // Keep type-only imports in the graph: a type import from an upper layer
    // still couples the layers. no-circular filters them out by dependency type.
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    // Report packages as node_modules/<name> instead of their versioned pnpm
    // store path, so a dependency bump does not invalidate the baseline.
    preserveSymlinks: true,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      mainFields: ["module", "main", "types", "typings"],
      extensions: [".ts", ".tsx", ".mts", ".d.ts", ".js", ".mjs", ".cjs", ".json"],
    },
    skipAnalysisNotInRules: true,
  },
};

export default config;
