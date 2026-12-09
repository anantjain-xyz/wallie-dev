// Pure rules behind the Claude Code project hooks in .claude/settings.json.
// Tested by src/lib/verification/agent-hooks.test.ts. These hooks only shorten
// the feedback loop for one agent tool; CI and the lefthook pre-push hook
// carry the guarantees for every contributor.

/**
 * Paths an agent must not edit directly. Returns a reason, or null.
 * `isBaseMigration(path)` says whether a migration already exists on the base
 * branch; migrations added on the current branch stay editable.
 *
 * @param {string} relativePath repository-relative path with forward slashes
 * @param {(path: string) => boolean} isBaseMigration
 * @returns {string | null}
 */
export function protectedEditReason(relativePath, isBaseMigration) {
  if (relativePath === "src/lib/supabase/database.types.ts") {
    return "src/lib/supabase/database.types.ts is generated. Change the schema with a migration, then run `pnpm db:types` against a local stack (`supabase start`).";
  }
  if (relativePath === "pnpm-lock.yaml") {
    return "pnpm-lock.yaml is generated. Change dependencies with `pnpm add`/`pnpm remove`, which rewrite the lockfile.";
  }
  if (relativePath.startsWith(".codex/environments/")) {
    return "`.codex/environments/` holds shared Codex environment definitions. Ask the user before changing them.";
  }
  if (
    /^supabase\/migrations\/[^/]+\.sql$/.test(relativePath) &&
    isBaseMigration(relativePath)
  ) {
    return "Migrations on the base branch are immutable (`pnpm check:migrations` fails on edits). Add a new migration with `pnpm db:migration:new <name>` instead.";
  }
  return null;
}

// Each rule matches within one shell command segment (split on ; & | and
// newlines), so `git status && git push` is still checked as two commands.
const BASH_RULES = [
  {
    pattern: /\bgit\b.*\s--no-verify\b/,
    reason:
      "`--no-verify` skips the repository's git hooks. Fix what the hook reports instead; if the hook itself is broken, tell the user.",
  },
  {
    pattern: /\bgit\b(?!.*\bstash\b).*\bpush\b.*\s(?:--force(?![-\w])|-[a-zA-Z]*f[a-zA-Z]*(?=\s|$))/,
    reason:
      "Plain force-push can overwrite someone else's commits. Use `git push --force-with-lease` if you knowingly rewrote your own branch.",
  },
  {
    pattern: /\bgit\b(?!.*\bstash\b).*\bpush\b.*\s\+\S/,
    reason:
      "A `+refspec` force-pushes. Use `git push --force-with-lease` if you knowingly rewrote your own branch.",
  },
  {
    pattern: /\bgit\b(?!.*\bstash\b).*\bpush\b.*\s(?:\S*:)?(?:refs\/heads\/)?main(?=\s|$)/,
    reason:
      "Do not push to `main`. Push a feature branch and open a pull request; the maintainer lands it.",
  },
  {
    pattern: /\bgit\b.*\breset\b.*\s--hard\b/,
    reason:
      "`git reset --hard` discards uncommitted work, possibly the user's. Use `git reset --keep <ref>` (refuses to drop local changes) or ask the user.",
  },
  {
    pattern: /\bgit\b.*\bclean\b.*\s(?:-[a-zA-Z]*f|--force\b)/,
    reason:
      "`git clean -f` permanently deletes untracked files, possibly the user's. Remove specific paths instead, or ask the user.",
  },
  {
    pattern: /\bpkill\b.*\s-[a-zA-Z]*f/,
    reason:
      "`pkill -f` matches command lines and can kill other agents' or the user's processes (dev servers, workers). Kill the exact PID you started instead.",
  },
  {
    pattern: /\bgh\s+repo\s+(?:create|delete)\b/,
    reason:
      "Do not create or delete GitHub repositories. Use the existing anantjain-xyz/wallie-dev repository with uniquely scoped test refs (see AGENTS.md).",
  },
];

/**
 * Returns a reason when a Bash command should be denied, or null.
 *
 * @param {string} command
 * @returns {string | null}
 */
export function deniedBashReason(command) {
  for (const segment of command.split(/[;&|\n]+/)) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    for (const rule of BASH_RULES) {
      if (rule.pattern.test(trimmed)) return rule.reason;
    }
  }
  return null;
}

/** Extensions Prettier and ESLint should see after an edit. */
export const FORMATTABLE = /\.(?:[cm]?[jt]sx?|json|jsonc|md|mdx|css|ya?ml|html)$/;
export const LINTABLE = /\.(?:[cm]?[jt]sx?)$/;
