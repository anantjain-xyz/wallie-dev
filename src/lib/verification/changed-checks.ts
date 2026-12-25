// Plans `pnpm check:changed`: the fast gates, scoped to the files that differ
// from the merge-base with the base branch. The runner is
// scripts/check-changed.ts; this module is pure so the plan can be tested.
//
// The plan is a shortcut for agents and the pre-push hook. CI still runs every
// required check on the whole repository.

export type ChangedCheckStep = Readonly<{
  /** Stable id, also used for `--skip`. */
  id: string;
  label: string;
  command: string;
  args: readonly string[];
  /** Why this step is in the plan. */
  reason: string;
}>;

export type ChangedCheckPlan = Readonly<{
  steps: readonly ChangedCheckStep[];
  /** Checks the plan cannot run locally or cheaply; printed as reminders. */
  notes: readonly string[];
}>;

export type ChangedCheckInput = Readonly<{
  /** Added, copied, modified, renamed (new path) or untracked files that exist. */
  changed: readonly string[];
  /** Files deleted relative to the base. */
  deleted: readonly string[];
  /** Run Vitest on tests related to the changed files. */
  tests: boolean;
  /** Run the changed pgTAP files against the local Supabase stack. */
  db: boolean;
}>;

/** Beyond this many files, run the repository-wide command instead. */
export const MAX_FILE_ARGUMENTS = 300;

/** Shared with `pnpm lint` users; `.wallie/` is git-ignored. */
export const ESLINT_CACHE_LOCATION = ".wallie/cache/eslint/";

const LINTABLE = /\.(?:[cm]?[jt]sx?)$/;
const TYPESCRIPT = /\.(?:[cm]?tsx?)$/;
const CODE = /\.(?:[cm]?[jt]sx?)$/;

const TYPECHECK_INPUTS = new Set(["tsconfig.json", "package.json", "pnpm-lock.yaml"]);
const UNUSED_INPUTS = new Set(["package.json", "knip.jsonc"]);
// Type-aware rules read tsconfig.typed-lint.json, which extends tsconfig.json,
// and eslint-rules/ reads the tsconfig.json nearest to each file. The manifest
// and lockfile pick the versions of ESLint and its plugins.
const LINT_CONFIG =
  /^(?:eslint\.config\.mjs|eslint-rules\/|package\.json$|pnpm-lock\.yaml$|tsconfig\.typed-lint\.json$|(?:.+\/)?tsconfig\.json$)/;
const CLOUDFLARE_INPUTS = /^(?:cloudflare\/|wrangler\.jsonc$|src\/worker\/|src\/env\/)/;
const VITEST_CONFIG = /^(?:vitest\.config\.ts|package\.json|pnpm-lock\.yaml|test\/)/;

function pnpmScript(id: string, label: string, script: string, reason: string): ChangedCheckStep {
  return { id, label, command: "pnpm", args: ["run", "--silent", script], reason };
}

function pnpmExec(
  id: string,
  label: string,
  bin: string,
  args: readonly string[],
  reason: string,
): ChangedCheckStep {
  return { id, label, command: "pnpm", args: ["exec", bin, ...args], reason };
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function planChangedChecks(input: ChangedCheckInput): ChangedCheckPlan {
  const changed = [...new Set(input.changed)].sort();
  const deleted = [...new Set(input.deleted)].sort();
  const all = [...changed, ...deleted];
  const steps: ChangedCheckStep[] = [];
  const notes: string[] = [];

  // Repository-wide, but each takes about a second.
  steps.push(
    pnpmScript(
      "validation-contract",
      "Validation contract",
      "verify:validation",
      "always (about 1 s)",
    ),
  );
  steps.push(
    pnpmScript("migrations", "Migration hygiene", "check:migrations", "always (about 1 s)"),
  );

  if (changed.length > 0) {
    steps.push(
      changed.length > MAX_FILE_ARGUMENTS
        ? pnpmScript(
            "format",
            "Prettier (all files)",
            "format:check",
            `${plural(changed.length, "changed file")}`,
          )
        : pnpmExec(
            "format",
            "Prettier",
            "prettier",
            ["--check", "--cache", "--ignore-unknown", "--", ...changed],
            plural(changed.length, "changed file"),
          ),
    );
  }

  const lintable = changed.filter((file) => LINTABLE.test(file));
  const lintConfigChanged = all.some((file) => LINT_CONFIG.test(file));
  if (lintConfigChanged || lintable.length > MAX_FILE_ARGUMENTS) {
    steps.push(
      pnpmExec(
        "lint",
        "ESLint (all files)",
        "eslint",
        [".", "--max-warnings=0", "--cache", "--cache-location", ESLINT_CACHE_LOCATION],
        lintConfigChanged ? "lint configuration changed" : plural(lintable.length, "changed file"),
      ),
    );
  } else if (lintable.length > 0) {
    steps.push(
      pnpmExec(
        "lint",
        "ESLint",
        "eslint",
        [
          "--max-warnings=0",
          "--no-warn-ignored",
          "--cache",
          "--cache-location",
          ESLINT_CACHE_LOCATION,
          "--",
          ...lintable,
        ],
        plural(lintable.length, "changed file"),
      ),
    );
  }

  const typescriptChanged = all.some(
    (file) =>
      (TYPESCRIPT.test(file) && !file.startsWith("cloudflare/")) || TYPECHECK_INPUTS.has(file),
  );
  if (typescriptChanged) {
    // tsconfig.json sets `incremental`, so this reuses tsconfig.tsbuildinfo
    // from earlier `pnpm typecheck` or `check:changed` runs.
    steps.push(pnpmScript("typecheck", "TypeScript", "typecheck", "TypeScript inputs changed"));
  }

  if (all.some((file) => CLOUDFLARE_INPUTS.test(file))) {
    steps.push(
      pnpmScript(
        "typecheck-cloudflare",
        "TypeScript (Cloudflare worker)",
        "typecheck:cloudflare",
        "worker, env or cloudflare/ files changed",
      ),
    );
    notes.push(
      "Cloudflare worker inputs changed: `pnpm check:cloudflare` also runs the workerd tests and the Wrangler build.",
    );
  }

  if (all.some((file) => CODE.test(file))) {
    steps.push(
      pnpmScript(
        "privileged-imports",
        "Privileged imports",
        "check:privileged-imports",
        "code changed (about 10 s)",
      ),
      pnpmScript(
        "trusted-prompts",
        "Trusted prompt sources",
        "check:trusted-prompts",
        "code changed (about 20 s)",
      ),
      pnpmScript("deps", "Module layering", "check:deps", "code changed (a few seconds)"),
    );
  }

  if (all.some((file) => CODE.test(file) || UNUSED_INPUTS.has(file))) {
    steps.push(
      pnpmScript(
        "unused",
        "Unused files, dependencies and exports (knip)",
        "check:unused",
        "code or dependencies changed (about 10 s)",
      ),
    );
  }

  const testInputs = changed.filter(
    (file) => CODE.test(file) && !file.startsWith("cloudflare/") && !file.startsWith("e2e/"),
  );
  if (input.tests && testInputs.length > 0) {
    steps.push(
      pnpmExec(
        "tests",
        "Vitest (related tests)",
        "vitest",
        ["related", "--run", "--passWithNoTests", ...testInputs],
        `tests that import ${plural(testInputs.length, "changed file")}`,
      ),
    );
  } else if (!input.tests && testInputs.length > 0) {
    notes.push("Tests were skipped (--no-tests). CI runs the full Vitest suite.");
  }
  if (input.tests && all.some((file) => VITEST_CONFIG.test(file))) {
    notes.push(
      "Test configuration, dependencies or shared test helpers changed: related-test selection can miss affected files. Run `pnpm test` for the full suite.",
    );
  }
  if (deleted.some((file) => CODE.test(file))) {
    notes.push(
      `${plural(deleted.length, "file")} deleted: TypeScript catches broken imports, but tests that only read the deleted files at runtime are not selected.`,
    );
  }

  const changedSqlTests = changed.filter(
    (file) => file.startsWith("supabase/tests/") && file.endsWith(".sql"),
  );
  const migrationsChanged = all.some((file) => file.startsWith("supabase/migrations/"));
  if (input.db && changedSqlTests.length > 0) {
    steps.push({
      id: "db-tests",
      label: "pgTAP (changed files)",
      command: "pnpm",
      // Repository-relative: check-db-tests forwards paths unchanged to
      // `supabase test db`, which resolves them from the repository root.
      args: ["run", "--silent", "check:db-tests", ...changedSqlTests],
      reason: `${plural(changedSqlTests.length, "changed pgTAP file")} (--db)`,
    });
  }
  if (migrationsChanged || changedSqlTests.length > 0) {
    notes.push(
      input.db
        ? "Database files changed: the pgTAP run uses the schema your local stack already has. After a migration change run `supabase db reset`, then `pnpm check:db-tests` and `pnpm db:types:check`."
        : "Database files changed: with a local stack (`supabase start`), run `supabase db reset`, then `pnpm check:db-tests` and `pnpm db:types:check`, or rerun with --db to run the changed pgTAP files.",
    );
  }
  if (migrationsChanged || all.some((file) => file.startsWith("docs/architecture/tla/"))) {
    notes.push(
      "If you changed session, job or run RPCs, rerun the TLA+ model with `pnpm check:tla` (needs Java 17+) and the drift fence with `pnpm check:tla-fence` (needs a local stack).",
    );
  }

  // Sort the slow steps first so they start first when steps run in parallel.
  const order = [
    "typecheck",
    "tests",
    "typecheck-cloudflare",
    "lint",
    "trusted-prompts",
    "privileged-imports",
    "unused",
    "deps",
    "db-tests",
    "format",
    "validation-contract",
    "migrations",
  ];
  steps.sort((left, right) => order.indexOf(left.id) - order.indexOf(right.id));
  return { steps, notes };
}
