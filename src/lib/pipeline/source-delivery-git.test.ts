import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { expect, it, vi } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";

import { captureSourceCheckpoint, readSourceBase } from "./source-checkpoint";
import { git } from "../../../test/support/isolated-git";
import { restoreAndPushSource } from "../../../test/support/source-delivery-git";

const runId = "00000000-0000-4000-8000-000000000001";
const retained = (headSha: string) => ({
  retainedRef: `refs/heads/wallie/checkpoints/${runId}/${headSha}`,
  runId,
});

it("rejects checkpoint byte corruption before starting any remote operation", async () => {
  await expect(
    restoreAndPushSource({
      baseSha: "a".repeat(40),
      headSha: "b".repeat(40),
      ...retained("b".repeat(40)),
      bytes: Buffer.from("corrupt"),
      sha256: "bad",
      remoteUrl: "https://github.com/acme/app.git",
      token: "secret",
    }),
  ).rejects.toThrow("integrity verification");
});

it("restores merge history whose bundle requires more than the shallow base commit", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  const root = mkdtempSync(join(tmpdir(), "wallie-source-merge-"));
  const remote = join(root, "remote.git");
  const repoGit = (...args: string[]) => git("-C", sandbox.repoPath, ...args);
  const change = (name: string) => {
    writeFileSync(join(sandbox.repoPath, name), name);
    repoGit("add", name);
    repoGit("commit", "-qm", name);
  };
  try {
    const branch = repoGit("branch", "--show-current");
    repoGit("checkout", "-qb", "side");
    change("side-before.txt");
    const sideBase = await readSourceBase(sandbox);
    repoGit("checkout", branch);
    change("main-before.txt");
    repoGit("merge", "--no-ff", "-qm", "Base merge", "side");
    const baseSha = await readSourceBase(sandbox);
    git("clone", "--bare", sandbox.repoPath, remote);
    repoGit("checkout", "side");
    change("side-after.txt");
    repoGit("checkout", branch);
    repoGit("merge", "--no-ff", "-qm", "Agent merge", "side");
    const checkpoint = await captureSourceCheckpoint({ sandbox, baseSha });
    if (checkpoint.kind !== "bundle") throw new Error("Missing bundle");
    const header = checkpoint.bytes.subarray(0, checkpoint.bytes.indexOf("\n\n")).toString("utf8");
    expect(header).toContain(`-${baseSha} `);
    expect(header).toContain(`-${sideBase} `);
    await sandbox.stop();
    const { retainedRef } = retained(checkpoint.headSha);
    await restoreAndPushSource(
      {
        ...checkpoint,
        ...retained(checkpoint.headSha),
        remoteUrl: "https://github.com/acme/app.git",
        token: "synthetic",
      },
      {
        execGit: (args, options) =>
          promisify(execFile)(
            "git",
            args.map((arg) =>
              arg === "https://github.com/acme/app.git" ? `file://${remote}` : arg,
            ),
            { ...options, encoding: "utf8" },
          ),
      },
    );
    expect(git("--git-dir", remote, "show", `${retainedRef}:side-after.txt`)).toBe(
      "side-after.txt",
    );
  } finally {
    await sandbox.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

it("rejects non-GitHub transports before invoking a Git subprocess", async () => {
  const bytes = Buffer.from("untrusted transport");
  const execGit = vi.fn();
  await expect(
    restoreAndPushSource(
      {
        baseSha: "a".repeat(40),
        headSha: "b".repeat(40),
        ...retained("b".repeat(40)),
        bytes,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        remoteUrl: "file:///private/source",
        token: "secret",
      },
      { execGit },
    ),
  ).rejects.toThrow("canonical GitHub");
  expect(execGit).not.toHaveBeenCalled();
});
