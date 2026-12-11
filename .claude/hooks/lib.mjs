// Shared plumbing for the Claude Code project hooks. Every helper fails open:
// a missing tool, a non-git directory or unparsable input means "allow".
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

/** Hooks are off when WALLIE_AGENT_HOOKS=0 (set it in .claude/settings.local.json `env`). */
export function hooksDisabled() {
  return process.env.WALLIE_AGENT_HOOKS === "0";
}

export function readInput() {
  try {
    return JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return null;
  }
}

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  return {
    ok: result.status === 0,
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    stdout: (result.stdout ?? "").trim(),
  };
}

export function repoRoot(cwd) {
  const result = run("git", ["rev-parse", "--show-toplevel"], { cwd });
  return result.ok ? result.stdout : null;
}

/** Repository-relative path with forward slashes, or null when outside `root`. */
export function relativeToRoot(root, filePath, cwd) {
  const absolute = isAbsolute(filePath) ? filePath : join(cwd, filePath);
  const path = relative(root, absolute);
  if (!path || path.startsWith("..") || isAbsolute(path)) return null;
  return path.split(sep).join("/");
}

/** Same resolution as `pnpm check:migrations` (src/lib/verification/migration-hygiene.ts). */
export function baseRef() {
  if (process.env.MIGRATIONS_BASE_REF) return process.env.MIGRATIONS_BASE_REF;
  if (process.env.GITHUB_BASE_REF) return `origin/${process.env.GITHUB_BASE_REF}`;
  return "origin/main";
}

export function bin(root, name) {
  const path = join(root, "node_modules", ".bin", name);
  return existsSync(path) ? path : null;
}

export function emit(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

/** Keep hook feedback short enough to read: the last `count` lines. */
export function tail(text, count) {
  const lines = text.trimEnd().split("\n");
  return lines.length <= count
    ? lines.join("\n")
    : [`… (${lines.length - count} earlier lines omitted)`, ...lines.slice(-count)].join("\n");
}
