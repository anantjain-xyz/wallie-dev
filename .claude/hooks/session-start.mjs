// SessionStart, Claude Code cloud sessions only: a cloud container is restored
// from a snapshot, so the base branch and node_modules can be older than the
// checkout. This fetches the base branch (so `pnpm check:changed`, the Stop
// hook and `check:migrations` compare against the real one) and reinstalls
// dependencies when the files that decide them changed since the last install.
//
// Runs synchronously, so the first prompt waits for it. Fails open: a failed
// fetch or install is reported to the agent as context, never as an error.
//
// Opt out with WALLIE_AGENT_SESSION_START=0 (or WALLIE_AGENT_HOOKS=0).
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { dependencyFingerprint, originBranch } from "./guards.mjs";
import { baseRef, emit, hooksDisabled, readInput, repoRoot, run, tail } from "./lib.mjs";

const FETCH_TIMEOUT_MS = 45_000;
const INSTALL_TIMEOUT_MS = 240_000;
/** Matches the depth of the cloud clone; only used when the clone is shallow. */
const SHALLOW_DEPTH = "50";
/** Files that decide what `pnpm install --frozen-lockfile` puts in node_modules. */
const DEPENDENCY_INPUTS = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"];

function refreshBase(root, notes) {
  const branch = originBranch(baseRef());
  if (!branch || !run("git", ["remote", "get-url", "origin"], { cwd: root }).ok) return;
  const remoteRef = `refs/remotes/origin/${branch}`;
  const before = run("git", ["rev-parse", "--verify", "--quiet", remoteRef], { cwd: root }).stdout;
  const shallow =
    run("git", ["rev-parse", "--is-shallow-repository"], { cwd: root }).stdout === "true";
  const fetched = run(
    "git",
    [
      "fetch",
      "--no-progress",
      "--no-tags",
      ...(shallow ? ["--depth", SHALLOW_DEPTH] : []),
      "origin",
      `+refs/heads/${branch}:${remoteRef}`,
    ],
    { cwd: root, timeout: FETCH_TIMEOUT_MS },
  );
  if (!fetched.ok) {
    notes.push(
      `Could not refresh origin/${branch}; it may be stale, which inflates \`pnpm check:changed\`. Run \`git fetch origin ${branch}\`.\n${tail(fetched.output, 5)}`,
    );
    return;
  }
  const after = run("git", ["rev-parse", "--verify", "--quiet", remoteRef], { cwd: root }).stdout;
  if (before && after && before !== after) {
    notes.push(
      `origin/${branch} was stale in this container and is now ${after.slice(0, 12)} (was ${before.slice(0, 12)}).`,
    );
  }
}

function installDependencies(root, notes) {
  if (!existsSync(join(root, "pnpm-lock.yaml"))) return;
  if (!run("pnpm", ["--version"], { cwd: root }).ok) return;
  const read = (path) => {
    try {
      return readFileSync(path);
    } catch {
      return null;
    }
  };
  const fingerprint = dependencyFingerprint([
    ...DEPENDENCY_INPUTS.map((name) => [name, read(join(root, name))]),
    // A change to the install step itself also invalidates the record.
    ["session-start.mjs", read(fileURLToPath(import.meta.url))],
  ]);
  // Inside node_modules, so the record disappears with the packages.
  const recordPath = join(root, "node_modules", ".wallie-session-start.sha256");
  if (read(recordPath)?.toString("utf8").trim() === fingerprint) return;

  // Remove the record first, so a failed install runs again next time.
  rmSync(recordPath, { force: true });
  const installed = run("pnpm", ["install", "--frozen-lockfile"], {
    cwd: root,
    timeout: INSTALL_TIMEOUT_MS,
  });
  if (!installed.ok) {
    notes.push(
      `\`pnpm install --frozen-lockfile\` failed, so node_modules may not match pnpm-lock.yaml. Fix that before trusting type or test failures.\n${tail(installed.output, 15)}`,
    );
    return;
  }
  try {
    writeFileSync(recordPath, `${fingerprint}\n`);
  } catch {
    // Without the record the next start installs again, which is only slower.
  }
}

function main() {
  const input = readInput();
  if (!input || hooksDisabled() || process.env.WALLIE_AGENT_SESSION_START === "0") return;
  if (process.env.CLAUDE_CODE_REMOTE !== "true") return;
  const root = repoRoot(input.cwd || process.cwd());
  if (!root) return;

  const notes = [];
  refreshBase(root, notes);
  installDependencies(root, notes);
  if (notes.length > 0) {
    emit({
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: notes.join("\n\n") },
    });
  }
}

try {
  main();
} catch {
  // Fail open.
}
