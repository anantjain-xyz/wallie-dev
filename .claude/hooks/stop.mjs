// Stop: run `pnpm check:changed` before the agent finishes, and send failures
// back so it can fix them. Cached by the working tree's hash: an unchanged
// tree that already passed is not checked again. Never blocks when pnpm,
// node_modules, git or the base branch are missing, when another checkout is
// already running the check (it shares this machine's CPU and memory), or on
// a second consecutive stop (`stop_hook_active`).
//
// Opt out with WALLIE_AGENT_STOP_CHECK=0 (or WALLIE_AGENT_HOOKS=0) in the
// `env` of your git-ignored .claude/settings.local.json.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  baseRef,
  bin,
  emit,
  hooksDisabled,
  readInput,
  repoRoot,
  run,
  runGroup,
  tail,
} from "./lib.mjs";

const CHECK_TIMEOUT_MS = 300_000;

/** Hash of the working tree including untracked, non-ignored files. */
function workingTreeHash(root) {
  const indexPath = run("git", ["rev-parse", "--git-path", "index"], { cwd: root }).stdout;
  const temporaryIndex = join(tmpdir(), `wallie-stop-index-${process.pid}`);
  try {
    try {
      writeFileSync(temporaryIndex, readFileSync(resolve(root, indexPath)));
    } catch {
      // No index yet: `git add -A` builds one from scratch.
    }
    const env = { ...process.env, GIT_INDEX_FILE: temporaryIndex };
    if (!run("git", ["add", "-A"], { cwd: root, env }).ok) return null;
    const tree = run("git", ["write-tree"], { cwd: root, env });
    return tree.ok ? tree.stdout : null;
  } finally {
    rmSync(temporaryIndex, { force: true });
  }
}

/** One check per machine-wide git repository at a time; stale locks are reclaimed. */
function acquireLock(root) {
  const commonDir = run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: root,
  }).stdout;
  if (!commonDir) return null;
  const lockPath = join(commonDir, "wallie-check-changed.lock");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return () => rmSync(lockPath, { force: true });
    } catch {
      let holder = Number.NaN;
      try {
        holder = Number(readFileSync(lockPath, "utf8"));
        process.kill(holder, 0);
        return null; // A live process holds the lock.
      } catch {
        rmSync(lockPath, { force: true }); // Stale or unreadable: reclaim once.
      }
    }
  }
  return null;
}

async function main() {
  const input = readInput();
  if (!input || hooksDisabled() || process.env.WALLIE_AGENT_STOP_CHECK === "0") return;
  if (input.stop_hook_active) return;

  const root = repoRoot(input.cwd || process.cwd());
  if (!root || !bin(root, "tsx") || !run("pnpm", ["--version"], { cwd: root }).ok) return;
  const base = baseRef();
  const mergeBase = run("git", ["merge-base", "HEAD", base], { cwd: root });
  if (!mergeBase.ok) return;

  const tree = workingTreeHash(root);
  if (!tree) return;
  const baseTree = run("git", ["rev-parse", `${mergeBase.stdout}^{tree}`], { cwd: root }).stdout;
  if (tree === baseTree) return; // Nothing changed relative to the base.

  const cacheDirectory = join(root, ".wallie", "cache");
  const cachePath = join(cacheDirectory, "agent-stop-check.json");
  try {
    const cached = JSON.parse(readFileSync(cachePath, "utf8"));
    if (cached.tree === tree && cached.base === mergeBase.stdout) return;
  } catch {
    // No cache yet.
  }

  const release = acquireLock(root);
  if (!release) {
    process.stderr.write(
      "Skipped `pnpm check:changed`: another checkout of this repository is running it. Run it yourself before finishing.\n",
    );
    return;
  }
  let signal;
  try {
    const result = await runGroup("pnpm", ["--silent", "check:changed"], {
      cwd: root,
      env: { ...process.env, FORCE_COLOR: "0" },
      timeout: CHECK_TIMEOUT_MS,
    });
    signal = result.signal;
    if (result.ok) {
      mkdirSync(cacheDirectory, { recursive: true });
      writeFileSync(cachePath, `${JSON.stringify({ tree, base: mergeBase.stdout })}\n`);
    } else if (result.status === 1) {
      emit({
        decision: "block",
        reason: `\`pnpm check:changed\` failed on your changes. Fix the failures below, or tell the user why they are expected.\n\n${tail(result.output, 120)}`,
      });
    }
    // Any other status (timeout, usage error, missing base) does not block.
  } finally {
    release();
  }
  if (signal) process.kill(process.pid, signal); // End as the signal asked.
}

await main();
