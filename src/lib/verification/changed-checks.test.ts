import { describe, expect, it } from "vitest";

import { MAX_FILE_ARGUMENTS, planChangedChecks, type ChangedCheckInput } from "./changed-checks";

function plan(input: Partial<ChangedCheckInput>) {
  return planChangedChecks({ changed: [], deleted: [], tests: true, db: false, ...input });
}

function ids(input: Partial<ChangedCheckInput>) {
  return plan(input).steps.map((step) => step.id);
}

function step(input: Partial<ChangedCheckInput>, id: string) {
  const found = plan(input).steps.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`No ${id} step`);
  return found;
}

describe("planChangedChecks", () => {
  it("always runs the one-second repository-wide checks", () => {
    expect(ids({})).toEqual(["validation-contract", "migrations"]);
  });

  it("only formats documentation changes", () => {
    expect(ids({ changed: ["docs/README.md"] })).toEqual([
      "format",
      "validation-contract",
      "migrations",
    ]);
    expect(step({ changed: ["docs/README.md"] }, "format").args).toEqual([
      "exec",
      "prettier",
      "--check",
      "--cache",
      "--ignore-unknown",
      "--",
      "docs/README.md",
    ]);
  });

  it("runs every scoped gate for a TypeScript change, slow steps first", () => {
    const changed = ["src/lib/utils.ts", "src/lib/utils.test.ts"];
    expect(ids({ changed })).toEqual([
      "typecheck",
      "tests",
      "lint",
      "trusted-prompts",
      "privileged-imports",
      "unused",
      "deps",
      "format",
      "validation-contract",
      "migrations",
    ]);
    expect(step({ changed }, "tests").args).toEqual([
      "exec",
      "vitest",
      "related",
      "--run",
      "--passWithNoTests",
      ...[...changed].sort(),
    ]);
    expect(step({ changed }, "lint").args).toContain("--no-warn-ignored");
  });

  it("lints the whole repository when lint configuration changes", () => {
    const lint = step({ changed: ["eslint-rules/wallie-supabase.mjs"] }, "lint");
    expect(lint.label).toBe("ESLint (all files)");
    expect(lint.args).toContain(".");
  });

  it.each(["tsconfig.typed-lint.json", "tsconfig.json"])(
    "lints the whole repository when %s changes the type-aware lint program",
    (file) => {
      const lint = step({ changed: [file] }, "lint");
      expect(lint.label).toBe("ESLint (all files)");
      expect(lint.reason).toBe("lint configuration changed");
    },
  );

  it("falls back to repository-wide commands for very large diffs", () => {
    const changed = Array.from({ length: MAX_FILE_ARGUMENTS + 1 }, (_, i) => `src/f${i}.ts`);
    expect(step({ changed }, "format").args).toEqual(["run", "--silent", "format:check"]);
    expect(step({ changed }, "lint").label).toBe("ESLint (all files)");
  });

  it("typechecks the Cloudflare worker only when its inputs change", () => {
    expect(ids({ changed: ["src/lib/utils.ts"] })).not.toContain("typecheck-cloudflare");
    expect(ids({ changed: ["src/worker/loop.ts"] })).toContain("typecheck-cloudflare");
    const cloudflareOnly = ids({ changed: ["cloudflare/index.ts"] });
    expect(cloudflareOnly).toContain("typecheck-cloudflare");
    expect(cloudflareOnly).not.toContain("typecheck");
    expect(cloudflareOnly).not.toContain("tests");
  });

  it("typechecks deletions and dependency changes", () => {
    expect(ids({ deleted: ["src/lib/old.ts"] })).toContain("typecheck");
    expect(ids({ changed: ["pnpm-lock.yaml"] })).toContain("typecheck");
  });

  it("skips tests with --no-tests and says so", () => {
    const result = plan({ changed: ["src/lib/utils.ts"], tests: false });
    expect(result.steps.map((s) => s.id)).not.toContain("tests");
    expect(result.notes.join("\n")).toContain("--no-tests");
  });

  it("runs changed pgTAP files only with --db", () => {
    const changed = ["supabase/tests/session_rls.sql"];
    expect(ids({ changed })).not.toContain("db-tests");
    expect(plan({ changed }).notes.join("\n")).toContain("--db");
    expect(step({ changed, db: true }, "db-tests").args).toEqual([
      "run",
      "--silent",
      "check:db-tests",
      "supabase/tests/session_rls.sql",
    ]);
  });

  it("reminds about database and model checks when migrations change", () => {
    const notes = plan({ changed: ["supabase/migrations/20261209000000_x.sql"] }).notes.join("\n");
    expect(notes).toContain("pnpm check:db-tests");
    expect(notes).toContain("pnpm check:tla");
    expect(notes).toContain("pnpm check:tla-fence");
  });
});
