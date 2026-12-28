// Pure rules behind the Claude Code project hooks in .claude/settings.json.
// Tested by src/lib/verification/agent-hooks.test.ts. These hooks only shorten
// the feedback loop for one agent tool; CI and the lefthook pre-push hook
// carry the guarantees for every contributor.
import { createHash } from "node:crypto";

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

// A shell (or eval) runs text handed to it, so that text stays checkable.
const SHELL_BEFORE_SCRIPT = /(?:^|[\s;&|(/])(?:(?:ba|z|da)?sh(?:\s+-\w+)*\s+-\w*c\w*|eval)\s*$/;
const SHELL_IN_LINE = /(?:^|[\s;&|(/])(?:(?:ba|z|da)?sh|eval)(?=\s|$)/;
const HEREDOC_START = /^<<(-?)\s*(['"]?)([A-Za-z_][\w-]*)\2/;

/** Index of the quote closing the one at `start`, or -1 when unterminated. */
function closingQuote(command, start) {
  const quote = command[start];
  if (quote === "'") return command.indexOf("'", start + 1);
  for (let index = start + 1; index < command.length; index += 1) {
    if (command[index] === "\\") index += 1;
    else if (command[index] === '"') return index;
  }
  return -1;
}

/**
 * Blanks text the shell treats as data: heredoc bodies and quoted arguments
 * such as commit messages and PR bodies, which often mention denied commands.
 * Text a shell will run stays: the script of `sh -c`/`bash -c`/`eval`, a
 * heredoc on a line that also names a shell (`cat <<EOF | bash`), and quoted
 * text containing command substitution. With `keepWords`, quoted single words
 * also stay, without their quotes, because the shell reads `"main"` as `main`.
 *
 * @param {string} command
 * @param {boolean} keepWords
 * @returns {string}
 */
function withoutInertText(command, keepWords) {
  /** @param {string} text */
  const script = (text) => (keepWords ? text.replace(/\\?["']/g, "") : text);
  let output = "";
  let lineStart = 0;
  /** @type {{ delimiter: string, stripTabs: boolean }[]} */
  const heredocs = [];
  let index = 0;
  while (index < command.length) {
    const char = command[index];
    if (char === "\n" && heredocs.length > 0) {
      const runsBody = SHELL_IN_LINE.test(command.slice(lineStart, index));
      index += 1;
      for (const { delimiter, stripTabs } of heredocs.splice(0)) {
        while (index < command.length) {
          const end = command.indexOf("\n", index);
          const stop = end === -1 ? command.length : end;
          const line = command.slice(index, stop);
          index = end === -1 ? command.length : end + 1;
          if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
          if (runsBody) output += `\n${script(line)}`;
        }
      }
      output += "\n";
      lineStart = index;
      continue;
    }
    if (char === "\n") lineStart = index + 1;
    if (char === "\\") {
      output += command.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (char === "<" && command[index + 1] === "<" && command[index + 2] !== "<") {
      const match = HEREDOC_START.exec(command.slice(index));
      if (match) {
        heredocs.push({ delimiter: match[3], stripTabs: match[1] === "-" });
        output += match[0];
        index += match[0].length;
        continue;
      }
    }
    if (char === "'" || char === '"') {
      const close = closingQuote(command, index);
      if (close === -1) return output + command.slice(index);
      const body = command.slice(index + 1, close);
      const substitutes = char === '"' && /\$\(|`/.test(body);
      if (substitutes || SHELL_BEFORE_SCRIPT.test(output)) output += ` ${script(body)} `;
      else output += keepWords && !/\s/.test(body) ? body : `${char}${char}`;
      index = close + 1;
      continue;
    }
    output += char;
    index += 1;
  }
  return output;
}

/**
 * Returns a reason when a Bash command should be denied, or null.
 *
 * @param {string} command
 * @returns {string | null}
 */
export function deniedBashReason(command) {
  // Both readings are checked, so keeping quoted words can only deny more.
  const text = `${withoutInertText(command, false)}\n${withoutInertText(command, true)}`;
  for (const segment of text.split(/[;&|\n]+/)) {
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

/**
 * The branch name of an `origin/<branch>` base ref, or null for any other ref
 * (a tag, a SHA, another remote), which the SessionStart hook leaves alone.
 *
 * @param {string} ref
 * @returns {string | null}
 */
export function originBranch(ref) {
  const match = /^origin\/([A-Za-z0-9][A-Za-z0-9._/-]*)$/.exec(ref);
  if (!match || match[1].includes("..") || match[1].endsWith("/")) return null;
  return match[1];
}

/**
 * Digest of the files that decide what `pnpm install` produces. A missing file
 * (null content) is part of the digest, so adding or removing one changes it.
 *
 * @param {ReadonlyArray<readonly [string, Uint8Array | string | null]>} entries name and content
 * @returns {string}
 */
export function dependencyFingerprint(entries) {
  const hash = createHash("sha256");
  for (const [name, content] of entries) {
    hash.update(`${name}\0${content === null ? "missing" : "present"}\0`);
    if (content !== null) hash.update(createHash("sha256").update(content).digest());
  }
  return hash.digest("hex");
}
