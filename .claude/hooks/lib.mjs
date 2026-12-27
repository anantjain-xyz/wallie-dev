// Shared plumbing for the Claude Code project hooks. Every helper fails open:
// a missing tool, a non-git directory or unparsable input means "allow".
import { spawn, spawnSync } from "node:child_process";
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

const STOP_SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"];
/** How long to wait for the output of a killed group before giving up on it. */
const KILLED_GROUP_MS = 5_000;

/**
 * Like `run`, for a command that starts processes of its own: they share a
 * process group, which is killed whole at the time limit or when this hook is
 * told to stop. `signal` is the signal that stopped the hook, if one did.
 */
export function runGroup(command, args, { timeout, ...options }) {
  return new Promise((resolve) => {
    let output = "";
    let signal = null;
    let giveUp;
    const onSignal = (name) => {
      signal = name;
      killGroup();
    };
    // Before the start: a signal that arrives right after it must not end this
    // hook while the command keeps running.
    for (const name of STOP_SIGNALS) process.on(name, onSignal);
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      ...options,
      detached: true, // The child leads a new group, whose id is its pid.
    });
    child.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (output += chunk));

    const finish = (status) => {
      clearTimeout(limit);
      clearTimeout(giveUp);
      for (const name of STOP_SIGNALS) process.off(name, onSignal);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ ok: status === 0, status, output, signal });
    };
    const killGroup = () => {
      // Node has not collected the child yet, so no other process can have its
      // pid. Once it has, the number may be reused and must not be signalled.
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return finish(null);
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL"); // No process groups on this platform.
      }
      giveUp ??= setTimeout(() => finish(null), KILLED_GROUP_MS);
    };
    const limit = setTimeout(killGroup, timeout);
    child.on("error", () => finish(null));
    // "close" follows the exit of every process that still holds the output.
    child.on("close", (status) => finish(status));
  });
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
