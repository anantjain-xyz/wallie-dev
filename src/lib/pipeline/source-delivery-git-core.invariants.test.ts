import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";

import { restoreAndPushSource } from "../../../test/support/source-delivery-git";
import { captureCommittedSourceCheckpoint, type SourceCheckpoint } from "./source-checkpoint";
import type { GitExecutor } from "./source-delivery-git-core";

const remoteUrl = "https://github.com/acme/app.git";
const branch = "wallie/attempt-1";
const runId = "5ed4d0b8-0000-4000-8000-000000000001";

const directory = mkdtempSync(join(tmpdir(), "wallie-delivery-invariants-"));
const remote = join(directory, "remote.git");
const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const remoteGit = (...args: string[]) => git("--git-dir", remote, ...args);

/** Commits known to the remote, by name; "head-n" are the checkpoints that can be delivered. */
const commits: Record<string, string> = {};
const bundles: Array<Extract<SourceCheckpoint, { kind: "bundle" }>> = [];
const heads = ["head-0", "head-1", "head-2"] as const;
const remoteStates = [
  "base",
  ...heads,
  "beside-base",
  "beside-head-0",
  "beside-head-1",
  "after-head-2",
  "unrelated-root",
] as const;

const isAncestor = (older: string, newer: string): boolean => {
  try {
    remoteGit("merge-base", "--is-ancestor", older, newer);
    return true;
  } catch {
    return false;
  }
};
const refs = (): Map<string, string> =>
  new Map(
    remoteGit("for-each-ref", "--format=%(refname) %(objectname)")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(" ") as [string, string]),
  );

beforeAll(async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    const local = (...args: string[]) => git("-C", sandbox.repoPath, ...args);
    const base = local("rev-parse", "HEAD");
    commits.base = base;
    git("clone", "-q", "--bare", sandbox.repoPath, remote);
    for (const head of heads) {
      await sandbox.writeFile(`${sandbox.repoPath}/source.txt`, `${head}\n`);
      local("add", "source.txt");
      local("commit", "-qm", head);
      commits[head] = local("rev-parse", "HEAD");
      const checkpoint = await captureCommittedSourceCheckpoint({
        sandbox,
        baseSha: base,
        headSha: commits[head],
      });
      if (checkpoint.kind !== "bundle") throw new Error("Missing bundle");
      bundles.push(checkpoint);
    }
    const tree = local("rev-parse", "HEAD^{tree}");
    for (const parent of ["base", "head-0", "head-1", "head-2"])
      commits[parent === "head-2" ? "after-head-2" : `beside-${parent}`] = local(
        "commit-tree",
        tree,
        "-p",
        commits[parent]!,
        "-m",
        `Someone else's work after ${parent}`,
      );
    commits["unrelated-root"] = local("commit-tree", tree, "-m", "Rewritten history");
    for (const [name, sha] of Object.entries(commits))
      local("push", "-q", remote, `${sha}:refs/keep/${name}`);
  } finally {
    await sandbox.stop();
  }
}, 30_000);
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("delivering a checkpoint to GitHub", () => {
  // Fix: 5ed4d0b8 (#562)
  it("never drops a commit from any remote ref, even one pushed while delivery runs, and reports only refs that hold the checkpoint", async () => {
    const state = fc.option(fc.constantFrom(...remoteStates), { nil: null, freq: 2 });
    await fc.assert(
      fc.asyncProperty(
        fc.nat({ max: heads.length - 1 }),
        state,
        state,
        fc.boolean(),
        async (index, before, racing, lostResponse) => {
          for (const mode of ["branch", "retained"] as const) {
            const { headSha, ...bundle } = bundles[index]!;
            const target =
              mode === "branch"
                ? `refs/heads/${branch}`
                : `refs/heads/wallie/checkpoints/${runId}/${headSha}`;
            for (const ref of refs().keys())
              if (!ref.startsWith("refs/keep/")) remoteGit("update-ref", "-d", ref);
            if (before) remoteGit("update-ref", target, commits[before]!);
            let held = refs();
            let raced = false;
            const execGit: GitExecutor = async (args, options) => {
              const pushes = args[0] === "push";
              if (pushes && racing && !raced) {
                raced = true;
                remoteGit("update-ref", target, commits[racing]!);
                held = refs();
              }
              const result = await promisify(execFile)(
                "git",
                args.map((arg) => (arg === remoteUrl ? `file://${remote}` : arg)),
                { ...options, encoding: "utf8" },
              );
              if (pushes && lostResponse) throw new Error("The push response was lost");
              return result;
            };
            const delivered = await restoreAndPushSource(
              {
                ...bundle,
                headSha,
                remoteUrl,
                token: "synthetic-token",
                ...(mode === "branch" ? { branch } : { retainedRef: target, runId }),
              },
              { execGit },
            ).catch(() => null);

            const after = refs();
            for (const [ref, sha] of held) {
              const now = after.get(ref);
              expect(now, `${mode}: ${ref} still exists`).toBeDefined();
              expect(isAncestor(sha, now!), `${mode}: ${ref} keeps its earlier commits`).toBe(true);
            }
            if (delivered !== null) {
              const ref = mode === "branch" ? `refs/heads/${delivered}` : delivered;
              expect(isAncestor(headSha, after.get(ref)!), `${mode}: ${ref} has the work`).toBe(
                true,
              );
            } else
              expect(mode, "a conflicting branch still has the recovery branch").toBe("retained");
          }
        },
      ),
      {
        numRuns: 12,
        endOnFailure: true,
        examples: [
          [1, "beside-head-0", null, false],
          [0, null, "beside-base", false],
        ],
      },
    );
  }, 30_000);
});
