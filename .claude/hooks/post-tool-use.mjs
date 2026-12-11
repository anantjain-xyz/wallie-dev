// PostToolUse(Edit|MultiEdit|Write): format the edited file with Prettier and
// report ESLint problems back to the agent. Skips silently when the file is
// outside the repository or node_modules is missing.
import { existsSync } from "node:fs";
import { join } from "node:path";

import { FORMATTABLE, LINTABLE } from "./guards.mjs";
import { bin, emit, hooksDisabled, readInput, relativeToRoot, repoRoot, run, tail } from "./lib.mjs";

const input = readInput();
const filePath = input?.tool_input?.file_path;
if (input && !hooksDisabled() && typeof filePath === "string") {
  const cwd = input.cwd || process.cwd();
  const root = repoRoot(cwd);
  const path = root && relativeToRoot(root, filePath, cwd);
  if (path && existsSync(join(root, path))) {
    const problems = [];
    const context = [];

    const prettier = bin(root, "prettier");
    if (prettier && FORMATTABLE.test(path)) {
      // --ignore-unknown and .prettierignore keep this a no-op for ignored files.
      const result = run(prettier, ["--write", "--ignore-unknown", "--log-level", "warn", path], {
        cwd: root,
        timeout: 20_000,
      });
      if (!result.ok && result.status !== null) {
        problems.push(`Prettier could not format ${path}:\n${tail(result.output, 40)}`);
      }
    }

    const eslint = bin(root, "eslint");
    if (eslint && LINTABLE.test(path)) {
      const result = run(
        eslint,
        [
          "--max-warnings=0",
          "--no-warn-ignored",
          "--cache",
          "--cache-location",
          ".wallie/cache/eslint/",
          path,
        ],
        { cwd: root, timeout: 45_000 },
      );
      if (result.status === 1) {
        problems.push(`ESLint reports problems in ${path}:\n${tail(result.output, 60)}`);
      }
    }

    if (/^supabase\/(?:migrations|tests)\/.+\.sql$/.test(path)) {
      context.push(
        "SQL changed. With a local stack (`supabase start`), run `supabase db reset`, then `pnpm check:db-tests` (pass changed supabase/tests files to narrow it) and `pnpm db:types:check`; CI runs them in the database-tests job.",
      );
    }

    if (problems.length > 0) {
      emit({ decision: "block", reason: problems.join("\n\n") });
    } else if (context.length > 0) {
      emit({
        hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context.join("\n") },
      });
    }
  }
}
