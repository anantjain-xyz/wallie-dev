// `pnpm check:changed`: the fast gates, scoped to what differs from the
// merge-base with the base branch (origin/main by default). The plan lives in
// src/lib/verification/changed-checks.ts.
//
// Usage: pnpm check:changed [--base <ref>] [--committed] [--no-tests] [--db]
//                           [--skip <id,...>] [--jobs <n>] [--list]
//
//   --base <ref>   Compare against <ref> instead of origin/main
//                  (also CHECK_CHANGED_BASE, MIGRATIONS_BASE_REF, GITHUB_BASE_REF).
//   --committed    Only files changed in commits (HEAD), not the working tree or
//                  untracked files. The pre-push hook uses this.
//   --no-tests     Skip the related Vitest run.
//   --db           Also run changed pgTAP files against the local Supabase stack.
//   --skip <ids>   Skip steps by id (see --list).
//   --jobs <n>     Run up to n steps at once (default 3).
//   --list         Print the plan without running it.
//
// This is a local shortcut. CI runs every required check on the whole tree.
import { spawn, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

import { planChangedChecks, type ChangedCheckStep } from "../src/lib/verification/changed-checks";
import { withoutRepositoryGitEnv } from "../src/lib/verification/git-environment";
import { resolveMigrationsBaseRef } from "../src/lib/verification/migration-hygiene";

type Options = {
  base: string;
  committed: boolean;
  db: boolean;
  jobs: number;
  list: boolean;
  skip: Set<string>;
  tests: boolean;
};

type StepResult = { step: ChangedCheckStep; code: number; output: string; seconds: number };

function usageError(message: string): never {
  console.error(`check:changed: ${message}`);
  console.error(
    "Usage: pnpm check:changed [--base <ref>] [--committed] [--no-tests] [--db] [--skip <id,...>] [--jobs <n>] [--list]",
  );
  process.exit(2);
}

function parseOptions(argv: readonly string[], env: NodeJS.ProcessEnv): Options {
  const options: Options = {
    base: env.CHECK_CHANGED_BASE || resolveMigrationsBaseRef(env),
    committed: false,
    db: false,
    jobs: 3,
    list: false,
    skip: new Set(),
    tests: true,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) usageError(`${argument} needs a value.`);
      index += 1;
      return next;
    };
    if (argument === "--") continue;
    else if (argument === "--base") options.base = value();
    else if (argument === "--committed") options.committed = true;
    else if (argument === "--db") options.db = true;
    else if (argument === "--list") options.list = true;
    else if (argument === "--no-tests") options.tests = false;
    else if (argument === "--skip") {
      for (const id of value().split(",")) if (id.trim()) options.skip.add(id.trim());
    } else if (argument === "--jobs") {
      const jobs = Number(value());
      if (!Number.isInteger(jobs) || jobs < 1) usageError("--jobs must be a positive integer.");
      options.jobs = jobs;
    } else usageError(`unknown argument ${argument}.`);
  }
  return options;
}

// As the pre-push hook, this process inherits GIT_DIR (and sometimes
// GIT_INDEX_FILE) from `git push`. The hook runs at the top of the work tree,
// so Git finds the same repository from the cwd without them; steps must not
// inherit them, or git fixture commands in temp directories write here.
const childEnv = withoutRepositoryGitEnv(process.env);

function git(args: readonly string[]) {
  return execFileSync("git", args, {
    encoding: "utf8",
    env: childEnv,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function tryGit(args: readonly string[]) {
  try {
    return git(args).trim();
  } catch {
    return null;
  }
}

function lines(output: string) {
  return output.split("\0").filter(Boolean);
}

function collectChanges(options: Options) {
  const baseCommit = tryGit(["rev-parse", "--verify", "--quiet", `${options.base}^{commit}`]);
  if (!baseCommit) {
    console.error(
      `check:changed: base ref ${options.base} does not resolve to a commit. Fetch it (e.g. \`git fetch origin main\`) or pass --base <ref>.`,
    );
    process.exit(2);
  }
  const mergeBase = tryGit(["merge-base", "HEAD", baseCommit]);
  if (!mergeBase) {
    console.error(
      `check:changed: no merge-base between HEAD and ${options.base} (shallow clone?). Fetch more history or pass --base <ref>.`,
    );
    process.exit(2);
  }
  // Without --committed, diffing against the merge-base compares the working
  // tree, so committed, staged and unstaged edits all count.
  const range = options.committed ? [mergeBase, "HEAD"] : [mergeBase];
  const changed = new Set(
    lines(git(["diff", "-z", "--name-only", "--no-renames", "--diff-filter=ACMRT", ...range])),
  );
  const deleted = lines(
    git(["diff", "-z", "--name-only", "--no-renames", "--diff-filter=D", ...range]),
  );
  if (!options.committed) {
    for (const file of lines(git(["ls-files", "-z", "--others", "--exclude-standard"]))) {
      changed.add(file);
    }
  }
  return {
    changed: [...changed].filter((file) => existsSync(file)),
    deleted,
    mergeBase,
  };
}

function runStep(step: ChangedCheckStep, base: string): Promise<StepResult> {
  const started = performance.now();
  return new Promise((resolveResult) => {
    const child = spawn(step.command, step.args, {
      // check:migrations compares against the same base as the file list.
      env: {
        ...childEnv,
        FORCE_COLOR: process.stdout.isTTY ? "1" : "0",
        MIGRATIONS_BASE_REF: base,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const finish = (code: number) =>
      resolveResult({ step, code, output, seconds: (performance.now() - started) / 1000 });
    child.on("error", (error) => {
      output += `${String(error)}\n`;
      finish(127);
    });
    child.on("close", (code) => finish(code ?? 1));
  });
}

async function runAll(steps: readonly ChangedCheckStep[], jobs: number, base: string) {
  const queue = [...steps];
  const results: StepResult[] = [];
  const worker = async () => {
    for (let step = queue.shift(); step; step = queue.shift()) {
      const result = await runStep(step, base);
      results.push(result);
      const status = result.code === 0 ? "PASS" : "FAIL";
      console.log(`${status}  ${step.label} (${result.seconds.toFixed(1)} s)`);
      if (result.code !== 0) {
        console.log(`----- ${step.label}: ${step.command} ${step.args.join(" ")}`);
        console.log(result.output.trimEnd());
        console.log(`----- end of ${step.label}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, steps.length) }, worker));
  return results;
}

async function main() {
  const started = performance.now();
  const options = parseOptions(process.argv.slice(2), process.env);
  const { changed, deleted, mergeBase } = collectChanges(options);
  const plan = planChangedChecks({ changed, deleted, tests: options.tests, db: options.db });
  const steps = plan.steps.filter((step) => !options.skip.has(step.id));

  console.log(
    `check:changed: ${changed.length} changed and ${deleted.length} deleted file(s) vs ${options.base} (merge-base ${mergeBase.slice(0, 12)})${options.committed ? ", committed changes only" : ""}.`,
  );
  if (options.list) {
    for (const step of plan.steps) {
      const skipped = options.skip.has(step.id) ? " [skipped]" : "";
      console.log(`- ${step.id}: ${step.label} — ${step.reason}${skipped}`);
    }
    for (const note of plan.notes) console.log(`Note: ${note}`);
    return;
  }

  const results = await runAll(steps, options.jobs, options.base);
  for (const note of plan.notes) console.log(`Note: ${note}`);
  const failed = results.filter((result) => result.code !== 0);
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (failed.length > 0) {
    console.error(
      `check:changed failed in ${seconds} s: ${failed.map((result) => result.step.label).join(", ")}.`,
    );
    process.exitCode = 1;
  } else {
    console.log(
      `check:changed passed ${results.length} step(s) in ${seconds} s. CI still runs the full checks.`,
    );
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
