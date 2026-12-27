import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { parse } from "yaml";

type PackageJson = {
  scripts?: unknown;
};

type ExpectedWorkflow = {
  delegation: string;
  expected: object;
  path: string;
};

const expectedScripts = {
  "verify:validation": "tsx scripts/verify-validation-contract.ts",
  "check:migrations": "tsx scripts/check-migrations.ts",
  "format:check": "prettier --check .",
  lint: "eslint . --max-warnings=0 --concurrency=3",
  // The whole project, tests included, needs more than Node's default 4 GB heap.
  typecheck: "node --max-old-space-size=8192 node_modules/typescript/bin/tsc --noEmit",
  "check:privileged-imports": "tsx scripts/verify-privileged-imports.ts",
  "check:trusted-prompts": "tsx scripts/verify-trusted-prompts.ts",
  "check:deps":
    "depcruise src cloudflare --config .dependency-cruiser.mjs --ignore-known .dependency-cruiser-known-violations.json && depcruise src/worker/index.ts cloudflare/index.ts --config .dependency-cruiser-runtime.mjs",
  // Runs knip with knip.jsonc. The loopback placeholders only let knip load
  // playwright.release.config.ts, which throws without release env.
  "check:unused":
    "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=knip SUPABASE_SECRET_KEY=knip knip --no-progress",
  test: "vitest run",
  "check:db-tests": "node --import tsx scripts/check-db-tests.ts",
  "check:continuity": "node --import tsx scripts/check-continuity.ts",
  "check:factory-runtime": "node --import tsx scripts/check-factory-runtime.ts",
  "db:types:check": "tsx scripts/check-db-types-drift.ts",
  "check:tla-fence": "tsx scripts/tla/check-fence.ts",
  "check:fast":
    "pnpm verify:validation && pnpm check:migrations && pnpm format:check && pnpm lint && pnpm typecheck && pnpm check:privileged-imports && pnpm check:trusted-prompts && pnpm check:deps && pnpm check:unused",
  "typecheck:cloudflare": "tsc --noEmit -p cloudflare/tsconfig.json",
  "test:cloudflare":
    "CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false WRANGLER_SEND_METRICS=false vitest run --config cloudflare/vitest.config.mts",
  "build:worker":
    "CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false WRANGLER_SEND_METRICS=false wrangler deploy --dry-run --outdir .wallie/cloudflare-build",
  "check:cloudflare": "pnpm typecheck:cloudflare && pnpm test:cloudflare && pnpm build:worker",
  check: "pnpm check:fast && pnpm test && pnpm check:cloudflare",
} as const;

const classifiedScripts = {
  "route-budget": ["build", "check:route-budgets"],
  "environment-dependent": [
    "analyze:authenticated-bundle",
    "db:types",
    "check:factory-runtime",
    // Needs Java; runs in .github/workflows/tla.yml, never in check:fast.
    "check:tla",
    "test:e2e:onboarding",
    "test:e2e:responsive",
    "test:e2e:session-prefetch",
    "test:benchmark:interaction",
    "test:benchmark:content-visibility",
    "bench:navigation",
    "bench:authenticated",
  ],
} as const;

const triggers = {
  push: { branches: ["main"] },
  pull_request: { branches: ["main"] },
};

// Pull-request runs share one group per ref and cancel superseded runs. Main
// pushes also share a group but never cancel the running run: GitHub keeps one
// run waiting and replaces it with the newest push. Any other event gets a
// unique group.
const concurrency = {
  group:
    "${{ github.workflow }}-${{ (github.event_name == 'pull_request' || github.event_name == 'push') && github.ref || github.run_id }}",
  "cancel-in-progress": "${{ github.event_name == 'pull_request' }}",
};

const unitTestShardCount = 5;
const databaseTestShardCount = 2;

const setupSteps = [
  {
    name: "Check out repository",
    uses: "actions/checkout@v4",
  },
  {
    name: "Set up pnpm",
    uses: "pnpm/action-setup@v4",
    with: { version: "10.15.0" },
  },
  {
    name: "Set up Node.js",
    uses: "actions/setup-node@v4",
    with: {
      "node-version": "22.13.0",
      cache: "pnpm",
    },
  },
  {
    name: "Install dependencies",
    run: "pnpm install --frozen-lockfile",
  },
];

// Every database job starts its own isolated local Supabase on a runner that is
// discarded with the job.
// The ports come first, before any other step opens connections.
const databaseSetupSteps = [
  {
    name: "Reserve the local Supabase ports",
    run: "sudo sysctl -w net.ipv4.ip_local_reserved_ports=54320-54329",
  },
  ...setupSteps,
  {
    name: "Set up Supabase CLI",
    uses: "supabase/setup-cli@aa3515eac405eac768fa4a72147c22d88a283c7b",
    with: { version: "2.113.0" },
  },
  {
    name: "Start isolated local Supabase",
    run: [
      'supabase start --exclude studio,edge-runtime,logflare,vector,supavisor > "$RUNNER_TEMP/supabase-start.log" 2>&1 || {',
      '  echo "::error::supabase start failed; its output follows."',
      '  cat "$RUNNER_TEMP/supabase-start.log"',
      "  exit 1",
      "}",
      "",
    ].join("\n"),
  },
];

const databaseTeardownSteps = [
  {
    name: "Print database diagnostics on failure",
    if: "failure()",
    run: [
      "docker ps -a",
      "if docker container inspect supabase_db_wallie-dev > /dev/null 2>&1; then",
      "  docker logs supabase_db_wallie-dev --tail 100",
      "else",
      '  echo "Container supabase_db_wallie-dev does not exist; see the Supabase start output above."',
      "fi",
      "",
    ].join("\n"),
  },
];

// Two parallel jobs run each `check:fast` command as its own step, so one CI
// round reports every failure. verifyFastValidationSteps() keeps the steps of
// both, taken together, identical to the package script, in order.
const formattingAndLintSteps = [
  { name: "Verify validation contract", script: "verify:validation" },
  { name: "Check migration hygiene", script: "check:migrations" },
  { name: "Check formatting", script: "format:check" },
  { name: "Lint", script: "lint" },
] as const;

const typesAndBoundariesSteps = [
  { name: "Typecheck", script: "typecheck" },
  { name: "Check privileged imports", script: "check:privileged-imports" },
  { name: "Check trusted prompt sources", script: "check:trusted-prompts" },
  { name: "Check module layering", script: "check:deps" },
  { name: "Check unused files, dependencies and exports", script: "check:unused" },
] as const;

const fastValidationSteps = [...formattingAndLintSteps, ...typesAndBoundariesSteps];

const fastValidationSetup = setupSteps.map((step) =>
  step.name === "Install dependencies" ? { ...step, id: "install" } : step,
);

// Pull requests restore these caches and main never does, so every main commit
// is still checked from scratch. Only main saves, so no pull request can put
// results into a cache that another one reads.
const fastValidationCaches: Record<
  string,
  { id: string; cache: string; path: string; prefix: string; options: string }
> = {
  // Only CI passes the cache options. A cache kept between local runs can hide a
  // syntax error: Prettier reports it once and then takes the file as checked.
  "format:check": {
    id: "format",
    cache: "prettier",
    path: ".wallie/prettier-cache",
    prefix: "prettier-",
    options: " --cache --cache-strategy content --cache-location .wallie/prettier-cache",
  },
  // TypeScript keeps old results when some options change, such as `target`.
  typecheck: {
    id: "typecheck",
    cache: "typecheck",
    path: "tsconfig.tsbuildinfo",
    prefix: "typecheck-${{ hashFiles('tsconfig.json') }}-",
    options: "",
  },
};

const fastValidationStep = ({
  name,
  script,
}: {
  name: string;
  script: string;
}): Record<string, unknown>[] => {
  const step = {
    name,
    if: "${{ !cancelled() && steps.install.outcome == 'success' }}",
    run: `pnpm ${script}`,
  };
  const cached = fastValidationCaches[script];
  if (!cached) return [step];
  const { id, cache, path, prefix, options } = cached;
  const key = `${prefix}\${{ github.sha }}`;
  return [
    {
      name: `Restore the ${cache} cache`,
      if: "${{ github.event_name == 'pull_request' }}",
      uses: "actions/cache/restore@v4",
      with: { path, key, "restore-keys": prefix },
    },
    { ...step, id, run: `${step.run}${options}` },
    {
      name: `Save the ${cache} cache`,
      if: `\${{ github.event_name == 'push' && steps.${id}.outcome == 'success' }}`,
      uses: "actions/cache/save@v4",
      with: { path, key },
    },
  ];
};

const expectedWorkflows: readonly ExpectedWorkflow[] = [
  {
    delegation: fastValidationSteps.map(({ script }) => `pnpm ${script}`).join(", "),
    expected: {
      name: "Lint and Format",
      on: triggers,
      permissions: { contents: "read" },
      concurrency,
      jobs: {
        "formatting-and-lint": {
          "runs-on": "ubuntu-latest",
          "timeout-minutes": 10,
          steps: [
            // check:migrations diffs migrations against the base branch, so it
            // needs history back to the merge-base.
            ...fastValidationSetup.map((step) =>
              step.name === "Check out repository" ? { ...step, with: { "fetch-depth": 0 } } : step,
            ),
            ...formattingAndLintSteps.flatMap(fastValidationStep),
          ],
        },
        "types-and-boundaries": {
          "runs-on": "ubuntu-latest",
          "timeout-minutes": 10,
          steps: [...fastValidationSetup, ...typesAndBoundariesSteps.flatMap(fastValidationStep)],
        },
        // Required `lint-and-format` status check: always runs and fails unless
        // both fast validation jobs succeeded.
        "lint-and-format": {
          needs: ["formatting-and-lint", "types-and-boundaries"],
          if: "always()",
          "runs-on": "ubuntu-latest",
          "timeout-minutes": 5,
          steps: [
            {
              name: "Require every fast validation job to pass",
              env: {
                LINT_RESULT: "${{ needs.formatting-and-lint.result }}",
                TYPES_RESULT: "${{ needs.types-and-boundaries.result }}",
              },
              run: [
                'if [ "$LINT_RESULT" != "success" ] || [ "$TYPES_RESULT" != "success" ]; then',
                `  echo "::error::Fast validation finished with formatting and lint '$LINT_RESULT' and types and boundaries '$TYPES_RESULT'; both must succeed."`,
                "  exit 1",
                "fi",
                'echo "All fast validation passed."',
                "",
              ].join("\n"),
            },
          ],
        },
      },
    },
    path: ".github/workflows/lint-and-format.yml",
  },
  {
    delegation: "pnpm test",
    expected: {
      name: "Test",
      on: triggers,
      permissions: { contents: "read" },
      concurrency,
      jobs: {
        "test-shard": {
          name: `test-shard (\${{ matrix.shard }}/${unitTestShardCount})`,
          "runs-on": "ubuntu-latest",
          "timeout-minutes": 10,
          strategy: {
            "fail-fast": false,
            matrix: {
              shard: Array.from({ length: unitTestShardCount }, (_, index) => index + 1),
            },
          },
          steps: [
            ...setupSteps,
            {
              name: "Run unit test shard",
              run: `pnpm test --shard=\${{ matrix.shard }}/${unitTestShardCount}`,
            },
          ],
        },
        // Required `test` status check: always runs and fails unless every
        // shard succeeded, so failed, cancelled, or skipped shards never pass.
        test: {
          needs: "test-shard",
          if: "always()",
          "runs-on": "ubuntu-latest",
          "timeout-minutes": 5,
          steps: [
            {
              name: "Require every unit test shard to pass",
              env: { SHARD_RESULT: "${{ needs.test-shard.result }}" },
              run: [
                'if [ "$SHARD_RESULT" != "success" ]; then',
                `  echo "::error::Unit test shards finished with result '$SHARD_RESULT'; every shard must succeed."`,
                "  exit 1",
                "fi",
                'echo "All unit test shards passed."',
                "",
              ].join("\n"),
            },
          ],
        },
        "browser-screenshot-runtime": {
          "runs-on": "ubuntu-22.04",
          "timeout-minutes": 15,
          env: {
            WALLIE_REQUIRE_BROWSER_CAPTURE_TESTS: "1",
            WALLIE_REQUIRE_BROWSER_VIDEO_TESTS: "1",
          },
          steps: [
            ...setupSteps,
            {
              name: "Bound apt mirror stalls",
              run: [
                "sudo tee /etc/apt/apt.conf.d/99-bound-mirror-stalls > /dev/null <<'APT'",
                'Acquire::Retries "2";',
                'APT::Acquire::Retries "2";',
                'Acquire::http::Timeout "15";',
                'Acquire::https::Timeout "15";',
                "APT",
                "",
              ].join("\n"),
            },
            {
              name: "Install Chromium",
              run: "bash scripts/ci/bounded-retry.sh 120 pnpm exec playwright-core install chromium",
            },
            {
              name: "Name the browser package cache",
              id: "browser-packages",
              run: 'echo "key=browser-packages-ffmpeg-$ImageOS-$ImageVersion-$(pnpm exec playwright-core --version | tr -dc 0-9.)" >> "$GITHUB_OUTPUT"',
            },
            {
              name: "Cache browser packages",
              uses: "actions/cache@v4",
              with: {
                path: "${{ runner.temp }}/browser-packages",
                key: "${{ steps.browser-packages.outputs.key }}-${{ hashFiles('scripts/ci/install-browser-runtime-packages.sh') }}",
              },
            },
            {
              name: "Install Chromium system dependencies and FFmpeg",
              env: { BROWSER_DEB_CACHE: "${{ runner.temp }}/browser-packages" },
              run: "bash scripts/ci/install-browser-runtime-packages.sh",
            },
            {
              name: "Verify browser evidence with Chromium and FFmpeg",
              run: "pnpm test src/lib/validation-evidence/browser-runtime.test.ts",
            },
          ],
        },
        "cloudflare-worker": {
          "runs-on": "ubuntu-latest",
          "timeout-minutes": 15,
          steps: [
            ...setupSteps.map((step) =>
              step.name === "Set up Node.js"
                ? { ...step, with: { "node-version": "22.23.1", cache: "pnpm" } }
                : step,
            ),
            { name: "Verify native Cloudflare worker", run: "pnpm check:cloudflare" },
          ],
        },
        // pgTAP shards, each with its own isolated local Supabase and four copies of its database.
        "database-test-shard": {
          name: `database-test-shard (\${{ matrix.shard }}/${databaseTestShardCount})`,
          "runs-on": "ubuntu-latest",
          "timeout-minutes": 10,
          env: { SUPABASE_TELEMETRY_DISABLED: "1" },
          strategy: {
            "fail-fast": false,
            matrix: {
              shard: Array.from({ length: databaseTestShardCount }, (_, index) => index + 1),
            },
          },
          steps: [
            ...databaseSetupSteps,
            {
              name: "Run database regression test shard",
              run: `pnpm check:db-tests --shard \${{ matrix.shard }}/${databaseTestShardCount} --lanes 4`,
            },
            ...databaseTeardownSteps,
          ],
        },
        "database-checks": {
          "runs-on": "ubuntu-latest",
          "timeout-minutes": 10,
          env: { SUPABASE_TELEMETRY_DISABLED: "1" },
          steps: [
            ...databaseSetupSteps,
            {
              name: "Verify generated database types",
              id: "db-types",
              "continue-on-error": true,
              run: "pnpm db:types:check",
            },
            {
              name: "Verify TLA+ model functions are unchanged",
              run: "pnpm check:tla-fence",
            },
            {
              name: "Verify checkpoint continuity and worker recovery",
              run: "pnpm check:continuity",
            },
            {
              name: "Verify concurrent checkpoint ownership",
              run: "node scripts/test-git-checkpoint-concurrency.mjs postgresql://postgres:postgres@127.0.0.1:54322/postgres",
            },
            {
              name: "Regenerate database types after drift",
              if: "always() && steps.db-types.outcome == 'failure'",
              run: "pnpm db:types",
            },
            {
              name: "Print database type drift",
              if: "always() && steps.db-types.outcome == 'failure'",
              run: "git diff --no-color -- src/lib/supabase/database.types.ts",
            },
            {
              name: "Upload regenerated database types",
              if: "always() && steps.db-types.outcome == 'failure'",
              uses: "actions/upload-artifact@v4",
              with: {
                name: "database-types",
                path: "src/lib/supabase/database.types.ts",
                "retention-days": 7,
              },
            },
            {
              name: "Fail on database type drift",
              if: "always() && steps.db-types.outcome == 'failure'",
              run: [
                'echo "::error::src/lib/supabase/database.types.ts differs from the migrated schema. Download the database-types artifact from this run (or run pnpm db:types locally) and commit it."',
                "exit 1",
                "",
              ].join("\n"),
            },
            ...databaseTeardownSteps,
          ],
        },
        // Required `database-tests` status check: always runs and fails unless
        // every pgTAP shard and the database checks succeeded.
        "database-tests": {
          needs: ["database-test-shard", "database-checks"],
          if: "always()",
          "runs-on": "ubuntu-latest",
          "timeout-minutes": 5,
          steps: [
            {
              name: "Require every database job to pass",
              env: {
                SHARD_RESULT: "${{ needs.database-test-shard.result }}",
                CHECKS_RESULT: "${{ needs.database-checks.result }}",
              },
              run: [
                'if [ "$SHARD_RESULT" != "success" ] || [ "$CHECKS_RESULT" != "success" ]; then',
                `  echo "::error::Database jobs finished with shards '$SHARD_RESULT' and checks '$CHECKS_RESULT'; every database job must succeed."`,
                "  exit 1",
                "fi",
                'echo "All database jobs passed."',
                "",
              ].join("\n"),
            },
          ],
        },
        "route-budgets": {
          "runs-on": "ubuntu-latest",
          "timeout-minutes": 15,
          steps: [
            ...setupSteps,
            {
              name: "Build production route diagnostics",
              run: "pnpm build",
            },
            {
              name: "Enforce route bundle ceilings",
              run: "pnpm check:route-budgets",
            },
          ],
        },
      },
    },
    path: ".github/workflows/test.yml",
  },
];

function hasOwn(object: object, property: string) {
  return Object.prototype.hasOwnProperty.call(object, property);
}

function readPackageScripts(projectDirectory: string, errors: string[]) {
  const packagePath = resolve(projectDirectory, "package.json");

  try {
    const packageJson = JSON.parse(readFileSync(packagePath, "utf8")) as PackageJson;
    if (
      typeof packageJson.scripts !== "object" ||
      packageJson.scripts === null ||
      Array.isArray(packageJson.scripts)
    ) {
      errors.push(
        "package.json#scripts must be an object. Restore the declared validation scripts before running validation.",
      );
      return {};
    }
    return packageJson.scripts as Record<string, unknown>;
  } catch (error) {
    errors.push(
      `Could not read package.json. Restore valid JSON before running validation: ${String(error)}`,
    );
    return {};
  }
}

function verifyExpectedScripts(scripts: Record<string, unknown>, errors: string[]) {
  for (const [name, expectedCommand] of Object.entries(expectedScripts)) {
    if (!hasOwn(scripts, name)) {
      errors.push(
        `Validation contract references missing package script "${name}". Restore "${name}" in package.json#scripts with command "${expectedCommand}".`,
      );
      continue;
    }

    if (scripts[name] !== expectedCommand) {
      errors.push(
        `Package script "${name}" drifted from the approved validation contract. Restore its exact non-mutating command: "${expectedCommand}".`,
      );
    }
  }
}

function verifyClassifiedScripts(scripts: Record<string, unknown>, errors: string[]) {
  for (const [classification, names] of Object.entries(classifiedScripts)) {
    for (const name of names) {
      if (!hasOwn(scripts, name)) {
        errors.push(
          `${classification} validation references missing package script "${name}". Restore "${name}" in package.json#scripts or deliberately update its explicit classification.`,
        );
      }
    }
  }
}

function verifyFastValidationSteps(errors: string[]) {
  const stepCommands = fastValidationSteps.map(({ script }) => `pnpm ${script}`).join(" && ");
  if (stepCommands !== expectedScripts["check:fast"]) {
    errors.push(
      `The lint-and-format workflow steps (${stepCommands}) drifted from package script "check:fast" (${expectedScripts["check:fast"]}). Update both together so CI runs exactly the fast validation profile.`,
    );
  }
}

function verifyExpectedWorkflows(projectDirectory: string, errors: string[]) {
  for (const workflow of expectedWorkflows) {
    let actual: unknown;

    try {
      actual = parse(readFileSync(resolve(projectDirectory, workflow.path), "utf8"));
    } catch (error) {
      errors.push(
        `Could not read ${workflow.path}. Restore the approved workflow before running validation: ${String(error)}`,
      );
      continue;
    }

    if (!isDeepStrictEqual(actual, workflow.expected)) {
      errors.push(
        `${workflow.path} drifted from its approved exact shape. Restore the direct "${workflow.delegation}" delegation and approved trigger, permissions, job, and step controls; update the explicit contract only when that required check intentionally changes.`,
      );
    }
  }
}

export function verifyValidationContract(projectDirectory = process.cwd()) {
  const errors: string[] = [];
  const scripts = readPackageScripts(projectDirectory, errors);

  verifyExpectedScripts(scripts, errors);
  verifyClassifiedScripts(scripts, errors);
  verifyFastValidationSteps(errors);
  verifyExpectedWorkflows(projectDirectory, errors);

  return errors;
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const errors = verifyValidationContract();
  if (errors.length === 0) {
    console.log(
      "Validation contract verified: fast validation and unit tests match CI without duplicate checks; route-budget and environment-dependent checks remain explicitly classified.",
    );
  } else {
    console.error("Validation contract drift detected:");
    for (const error of errors) console.error(`- ${error}`);
    process.exitCode = 1;
  }
}
