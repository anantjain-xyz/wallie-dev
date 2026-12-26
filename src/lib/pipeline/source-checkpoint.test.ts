import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

import { shellJoin } from "@/lib/sandbox/command";
import { FakeSandbox } from "@/lib/sandbox/fake";
import type { SandboxExecOptions } from "@/lib/sandbox/types";

import {
  captureCommittedSourceCheckpoint,
  captureSourceCheckpoint,
  MAX_SOURCE_CHECKPOINT_BYTES,
  readSourceBase,
  ReservedPathCheckpointError,
  SOURCE_CHECKPOINT_REF,
  UnsafeRuntimeCheckpointError,
  UnsupportedSourceTransformError,
} from "./source-checkpoint";

function git(sandbox: FakeSandbox, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: sandbox.repoPath,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function commit(sandbox: FakeSandbox): void {
  git(sandbox, "add", "--all");
  git(sandbox, "commit", "-qm", "Fixture source");
}

it("bundles a selected commit from a shallow live checkout without touching its branch, index, or worktree", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  const recovery = mkdtempSync(join(tmpdir(), "wallie-live-source-restore-"));
  const remote = join(recovery, "remote.git");
  const checkout = join(recovery, "checkout");
  const remoteGit = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    await sandbox.writeFile(`${sandbox.repoPath}/base.txt`, "new shallow base\n");
    commit(sandbox);
    const baseSha = await readSourceBase(sandbox);
    remoteGit(recovery, "clone", "--bare", sandbox.repoPath, remote);
    rmSync(sandbox.repoPath, { recursive: true, force: true });
    remoteGit(recovery, "clone", "--depth=1", `file://${remote}`, sandbox.repoPath);
    git(sandbox, "config", "user.name", "Fixture");
    git(sandbox, "config", "user.email", "fixture@example.com");
    expect(git(sandbox, "rev-parse", "--is-shallow-repository")).toBe("true");
    await sandbox.writeFile(`${sandbox.repoPath}/build.txt`, "committed build work\n");
    commit(sandbox);
    const headSha = await readSourceBase(sandbox);
    await sandbox.writeFile(`${sandbox.repoPath}/build.txt`, "a later commit\n");
    commit(sandbox);
    const laterSha = await readSourceBase(sandbox);
    await sandbox.writeFile(`${sandbox.repoPath}/build.txt`, "staged work\n");
    git(sandbox, "add", "build.txt");
    await sandbox.writeFile(`${sandbox.repoPath}/build.txt`, "unstaged work\n");
    await sandbox.writeFile(`${sandbox.repoPath}/untracked.txt`, "untracked work\n");
    const indexPath = join(sandbox.repoPath, ".git/index");
    const originalIndex = readFileSync(indexPath);
    const originalRefs = git(sandbox, "show-ref");

    const source = await captureCommittedSourceCheckpoint({ sandbox, baseSha, headSha });

    expect(source.kind).toBe("bundle");
    if (source.kind !== "bundle") throw new Error("Missing bundle");
    expect(source.headSha).toBe(headSha);
    expect(await readSourceBase(sandbox)).toBe(laterSha);
    expect(git(sandbox, "show-ref")).toBe(originalRefs);
    expect(readFileSync(indexPath)).toEqual(originalIndex);
    expect(await sandbox.readFile(`${sandbox.repoPath}/build.txt`)).toBe("unstaged work\n");
    expect(await sandbox.readFile(`${sandbox.repoPath}/untracked.txt`)).toBe("untracked work\n");
    await sandbox.stop();

    const bundlePath = join(recovery, "source.bundle");
    writeFileSync(bundlePath, source.bytes);
    remoteGit(recovery, "clone", "--depth=1", `file://${remote}`, checkout);
    // A detached repack can race cleanup of this temporary checkout.
    remoteGit(
      checkout,
      "fetch",
      "--no-auto-maintenance",
      bundlePath,
      `${SOURCE_CHECKPOINT_REF}:refs/heads/recovered`,
    );
    expect(remoteGit(checkout, "rev-parse", "recovered")).toBe(headSha);
    expect(remoteGit(checkout, "show", "recovered:build.txt")).toBe("committed build work");
  } finally {
    await sandbox.stop();
    rmSync(recovery, { recursive: true, force: true });
  }
});

it.each(["known credential", "reserved runtime path"])(
  "rejects a reverted %s in the live checkpoint history",
  async (kind) => {
    const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
    try {
      const baseSha = await readSourceBase(sandbox);
      const credential = "wallie-sensitive-fixture-value";
      const path = kind === "known credential" ? "build.txt" : "prompt.txt";
      await sandbox.writeFile(
        `${sandbox.repoPath}/${path}`,
        kind === "known credential" ? credential : "private runtime file",
      );
      commit(sandbox);
      git(sandbox, "revert", "--no-edit", "HEAD");
      const headSha = await readSourceBase(sandbox);

      await expect(
        captureCommittedSourceCheckpoint({
          sandbox,
          baseSha,
          headSha,
          sensitiveValues: [credential],
        }),
      ).rejects.toBeInstanceOf(
        kind === "known credential" ? UnsafeRuntimeCheckpointError : ReservedPathCheckpointError,
      );
      expect(git(sandbox, "for-each-ref", SOURCE_CHECKPOINT_REF)).toBe("");
    } finally {
      await sandbox.stop();
    }
  },
);

it("rejects attributes in the selected commit without invoking a configured filter", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    const baseSha = await readSourceBase(sandbox);
    await sandbox.writeFile(`${sandbox.repoPath}/.gitattributes`, "build.txt filter=mask\n");
    await sandbox.writeFile(`${sandbox.repoPath}/build.txt`, "build work\n");
    commit(sandbox);
    const headSha = await readSourceBase(sandbox);
    rmSync(join(sandbox.repoPath, ".gitattributes"));
    git(sandbox, "config", "filter.mask.clean", "touch .git/filter-ran && cat");

    await expect(
      captureCommittedSourceCheckpoint({ sandbox, baseSha, headSha }),
    ).rejects.toBeInstanceOf(UnsupportedSourceTransformError);
    expect(existsSync(join(sandbox.repoPath, ".git/filter-ran"))).toBe(false);
  } finally {
    await sandbox.stop();
  }
});

it("restores committed, unstaged and untracked source after the original sandbox is destroyed", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  const recovery = mkdtempSync(join(tmpdir(), "wallie-source-restore-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: recovery,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  try {
    const baseSha = await readSourceBase(sandbox);
    // A recovery checkout has only the original base; the incremental bundle
    // must supply all agent commits and the final working-tree checkpoint.
    git("clone", "--bare", sandbox.repoPath, join(recovery, "base.git"));
    await sandbox.writeFile(`${sandbox.repoPath}/committed.txt`, "agent commit\n");
    expect(await (await sandbox.exec("git", ["add", "committed.txt"])).exitCode).toBe(0);
    expect(await (await sandbox.exec("git", ["commit", "-qm", "Agent change"])).exitCode).toBe(0);
    await sandbox.writeFile(`${sandbox.repoPath}/committed.txt`, "unstaged edit\n");
    await sandbox.writeFile(`${sandbox.repoPath}/generated.txt`, "generated work\n");
    const source = await captureSourceCheckpoint({ sandbox, baseSha });
    expect(source.kind).toBe("bundle");
    if (source.kind !== "bundle") throw new Error("Missing bundle");
    await sandbox.stop();
    const bundle = join(recovery, "source.bundle");
    writeFileSync(bundle, source.bytes);
    git(
      "--git-dir",
      join(recovery, "base.git"),
      "fetch",
      bundle,
      `${SOURCE_CHECKPOINT_REF}:refs/heads/recovered`,
    );
    expect(git("--git-dir", join(recovery, "base.git"), "rev-parse", "recovered")).toBe(
      source.headSha,
    );
    expect(git("--git-dir", join(recovery, "base.git"), "show", "recovered:committed.txt")).toBe(
      "unstaged edit",
    );
    expect(git("--git-dir", join(recovery, "base.git"), "show", "recovered:generated.txt")).toBe(
      "generated work",
    );
    expect(
      source.bytes
        .toString("utf8")
        .split("\n")
        .some((line) => line.startsWith(`-${baseSha} `)),
    ).toBe(true);
  } finally {
    await sandbox.stop();
    rmSync(recovery, { recursive: true, force: true });
  }
});

it("records no source delivery for an unchanged analysis-only checkout", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    const baseSha = await readSourceBase(sandbox);
    expect(await captureSourceCheckpoint({ sandbox, baseSha })).toEqual({
      kind: "unchanged",
      baseSha,
      headSha: baseSha,
    });
  } finally {
    await sandbox.stop();
  }
});

it("captures actual source objects instead of a Git replacement tree", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    await sandbox.writeFile(`${sandbox.repoPath}/source.txt`, "original source\n");
    commit(sandbox);
    const baseSha = await readSourceBase(sandbox);
    await sandbox.writeFile(`${sandbox.repoPath}/source.txt`, "replacement source\n");
    commit(sandbox);
    const replacement = await readSourceBase(sandbox);
    git(sandbox, "checkout", "--detach", baseSha);
    git(sandbox, "replace", baseSha, replacement);
    expect(git(sandbox, "show", "HEAD:source.txt")).toBe("replacement source");
    expect(await captureSourceCheckpoint({ sandbox, baseSha })).toEqual({
      kind: "unchanged",
      baseSha,
      headSha: baseSha,
    });
    expect(await sandbox.readFile(`${sandbox.repoPath}/source.txt`)).toBe("original source\n");
  } finally {
    await sandbox.stop();
  }
});

it.each(["worktree", "index", "info", "HEAD", "literal-unspecified", "literal-unset"])(
  "rejects masking content filters from %s attributes without invoking them during capture",
  async (location) => {
    const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
    try {
      const filterLog = `${sandbox.repoPath}/.git/filter-ran`;
      const filterName = location.startsWith("literal-")
        ? location.slice("literal-".length)
        : "mask";
      git(
        sandbox,
        "config",
        `filter.${filterName}.clean`,
        'printf "called\\n" >> .git/filter-ran; sed s/modified/original/g',
      );
      await sandbox.writeFile(
        `${sandbox.repoPath}/.gitattributes`,
        `source.txt filter=${filterName}\n`,
      );
      await sandbox.writeFile(`${sandbox.repoPath}/source.txt`, "original\n");
      commit(sandbox);
      const baseSha = await readSourceBase(sandbox);
      await sandbox.writeFile(`${sandbox.repoPath}/source.txt`, "modified\n");
      expect(git(sandbox, "status", "--porcelain")).toBe("");
      if (location === "index") {
        // A worktree-only disabling edit cannot hide an active index attribute.
        await sandbox.writeFile(`${sandbox.repoPath}/.gitattributes`, "");
      } else if (location === "info") {
        await sandbox.writeFile(`${sandbox.repoPath}/.gitattributes`, "");
        git(sandbox, "add", ".gitattributes");
        await sandbox.writeFile(
          `${sandbox.repoPath}/.git/info/attributes`,
          "source.txt filter=mask\n",
        );
      } else if (location === "HEAD") {
        await sandbox.writeFile(`${sandbox.repoPath}/.gitattributes`, "");
        git(sandbox, "add", ".gitattributes");
        rmSync(`${sandbox.repoPath}/.gitattributes`);
      }
      rmSync(filterLog, { force: true });
      await expect(captureSourceCheckpoint({ sandbox, baseSha })).rejects.toBeInstanceOf(
        UnsupportedSourceTransformError,
      );
      expect(existsSync(filterLog)).toBe(false);
      expect(await sandbox.readFile(`${sandbox.repoPath}/source.txt`)).toBe("modified\n");
      expect(git(sandbox, "rev-parse", "HEAD")).toBe(baseSha);
    } finally {
      await sandbox.stop();
    }
  },
);

it("rejects normalization attributes before publishing transformed source bytes", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    const baseSha = await readSourceBase(sandbox);
    await sandbox.writeFile(`${sandbox.repoPath}/.gitattributes`, "*.txt text=auto\n");
    await sandbox.writeFile(`${sandbox.repoPath}/source.txt`, "source with CRLF\r\n");
    await expect(captureSourceCheckpoint({ sandbox, baseSha })).rejects.toBeInstanceOf(
      UnsupportedSourceTransformError,
    );
    expect(await sandbox.readFile(`${sandbox.repoPath}/source.txt`)).toBe("source with CRLF\r\n");
  } finally {
    await sandbox.stop();
  }
});

it.each(["--assume-unchanged", "--skip-worktree"])(
  "rejects %s index entries instead of omitting hidden source edits",
  async (flag) => {
    const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
    try {
      const path = "hidden-source.txt";
      await sandbox.writeFile(`${sandbox.repoPath}/${path}`, "original source\n");
      commit(sandbox);
      const baseSha = await readSourceBase(sandbox);
      git(sandbox, "update-index", flag, "--", path);
      await sandbox.writeFile(`${sandbox.repoPath}/${path}`, "source edited after validation\n");
      // Git's ordinary cleanliness check omits exactly the edit that must not
      // disappear when Wallie destroys the sandbox after publishing a checkpoint.
      expect(git(sandbox, "status", "--porcelain")).toBe("");
      const capture = captureSourceCheckpoint({ sandbox, baseSha });
      await expect(capture).rejects.toThrow(/^Could not preserve the source checkpoint\.$/);
      await expect(capture).rejects.toMatchObject({
        failure: { kind: "script", step: "index-flags", exitCode: 41 },
      });
      expect(await sandbox.readFile(`${sandbox.repoPath}/${path}`)).toBe(
        "source edited after validation\n",
      );
      expect(git(sandbox, "rev-parse", "HEAD")).toBe(baseSha);
      expect(git(sandbox, "ls-files", "-v", "--", path).slice(0, 1)).toBe(
        flag === "--assume-unchanged" ? "h" : "S",
      );
    } finally {
      await sandbox.stop();
    }
  },
);

it("captures same-size source edits hidden by repository stat-trust configuration", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    const path = `${sandbox.repoPath}/same-stat-source.txt`;
    const timestamp = new Date("2020-01-01T00:00:00Z");
    await sandbox.writeFile(path, "old source\n");
    utimesSync(path, timestamp, timestamp);
    commit(sandbox);
    const baseSha = await readSourceBase(sandbox);
    git(sandbox, "config", "core.trustctime", "false");
    git(sandbox, "config", "core.checkStat", "minimal");
    await sandbox.writeFile(path, "new source\n");
    utimesSync(path, timestamp, timestamp);
    expect(git(sandbox, "status", "--porcelain")).toBe("");
    const source = await captureSourceCheckpoint({ sandbox, baseSha });
    expect(source.kind).toBe("bundle");
    expect(git(sandbox, "show", `${source.headSha}:same-stat-source.txt`)).toBe("new source");
  } finally {
    await sandbox.stop();
  }
});

it("does not invoke a repository-configured filesystem monitor during source capture", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    const baseSha = await readSourceBase(sandbox);
    const hook = `${sandbox.repoPath}/.git/capture-fsmonitor`;
    await sandbox.writeFile(hook, '#!/bin/sh\ntouch "$0.ran"\nprintf "token\\0"\n', {
      mode: 0o755,
    });
    git(sandbox, "config", "core.fsmonitor", hook);
    await sandbox.writeFile(`${sandbox.repoPath}/source.txt`, "preserve this source\n");
    const source = await captureSourceCheckpoint({ sandbox, baseSha });
    expect(source.kind).toBe("bundle");
    expect(existsSync(`${hook}.ran`)).toBe(false);
    expect(git(sandbox, "show", `${source.headSha}:source.txt`)).toBe("preserve this source");
  } finally {
    await sandbox.stop();
  }
});

it("ignores repository hooks during the checkpoint commit", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    const baseSha = await readSourceBase(sandbox);
    await sandbox.writeFile(`${sandbox.repoPath}/.git/hooks/pre-commit`, "#!/bin/sh\nexit 99\n", {
      mode: 0o755,
    });
    await sandbox.writeFile(`${sandbox.repoPath}/generated.txt`, "source");
    expect((await captureSourceCheckpoint({ sandbox, baseSha })).kind).toBe("bundle");
  } finally {
    await sandbox.stop();
  }
});

it("deliberately preserves safe deletions, renames, ignored tracked edits and unusual filenames", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    await sandbox.writeFile(`${sandbox.repoPath}/deleted.ts`, "remove this\n");
    await sandbox.writeFile(`${sandbox.repoPath}/old name.ts`, "rename this\n");
    await sandbox.writeFile(`${sandbox.repoPath}/tracked.generated.ts`, "tracked source\n");
    commit(sandbox);
    const baseSha = await readSourceBase(sandbox);
    rmSync(join(sandbox.repoPath, "deleted.ts"));
    git(sandbox, "mv", "old name.ts", "new\nname.ts");
    await sandbox.writeFile(`${sandbox.repoPath}/.gitignore`, "*.generated.ts\nignored-output/\n");
    await sandbox.writeFile(`${sandbox.repoPath}/tracked.generated.ts`, "changed tracked source\n");
    await sandbox.writeFile(
      `${sandbox.repoPath}/ignored-output/secret.txt`,
      "ignored local file\n",
    );
    await sandbox.writeFile(`${sandbox.repoPath}/space and\nnewline.ts`, "safe source\n");
    await sandbox.writeFile(`${sandbox.repoPath}/:(glob)**.ts`, "literal source path\n");
    await sandbox.writeFile(`${sandbox.repoPath}/docs/prompt.txt`, "a product prompt fixture\n");
    await sandbox.writeFile(`${sandbox.repoPath}/src/auth.json`, '{"public":true}\n');

    const source = await captureSourceCheckpoint({ sandbox, baseSha });
    expect(source.kind).toBe("bundle");
    expect(source.headSha).toBe(git(sandbox, "rev-parse", "HEAD"));
    const paths = git(sandbox, "ls-tree", "-rz", "--name-only", source.headSha).split("\0");
    expect(paths).not.toContain("deleted.ts");
    expect(paths).not.toContain("old name.ts");
    expect(paths).not.toContain("ignored-output/secret.txt");
    expect(paths).toEqual(
      expect.arrayContaining([
        "new\nname.ts",
        "space and\nnewline.ts",
        ":(glob)**.ts",
        "docs/prompt.txt",
        "src/auth.json",
      ]),
    );
    expect(git(sandbox, "show", `${source.headSha}:tracked.generated.ts`)).toBe(
      "changed tracked source",
    );
    expect(git(sandbox, "status", "--porcelain")).toBe("");
    const capture = sandbox.calls.find((call) => call.cmd === "bash")!;
    expect(capture.args[1]).not.toContain("git add --all");
  } finally {
    await sandbox.stop();
  }
});

it.each([
  "prompt.txt",
  "auth.json",
  "codex/auth.json",
  "data/opencode/auth.json",
  ".codex/auth.json",
  ".claude/cache.json",
  ".cursor/auth.json",
  ".config/opencode/auth.json",
  ".local/share/opencode/auth.json",
  ".git-credentials",
  ".env",
  ".env.local",
  "apps/web/.env.production.local",
  ".wallie-runner-copy/prompt.txt",
  "nested/wallie-codex-copy/prompt.txt",
])("rejects copied runtime path %s before changing the index", async (path) => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    const baseSha = await readSourceBase(sandbox);
    await sandbox.writeFile(`${sandbox.repoPath}/${path}`, "synthetic runtime material");
    await sandbox.writeFile(`${sandbox.repoPath}/safe.ts`, "safe source");
    await expect(captureSourceCheckpoint({ sandbox, baseSha })).rejects.toBeInstanceOf(
      ReservedPathCheckpointError,
    );
    expect(git(sandbox, "rev-parse", "HEAD")).toBe(baseSha);
    expect(git(sandbox, "diff", "--cached", "--name-only")).toBe("");
    expect(await sandbox.readFile(`${sandbox.repoPath}/${path}`)).toBe(
      "synthetic runtime material",
    );
    expect(await sandbox.readFile(`${sandbox.repoPath}/safe.ts`)).toBe("safe source");
  } finally {
    await sandbox.stop();
  }
});

it.each(["committed", "intermediate", "edited base"])(
  "rejects %s runtime files even when the final worktree appears safe",
  async (kind) => {
    const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
    try {
      const path = ".codex/auth.json";
      if (kind === "edited base") {
        await sandbox.writeFile(`${sandbox.repoPath}/${path}`, "original trusted fixture");
        commit(sandbox);
      }
      const baseSha = await readSourceBase(sandbox);
      await sandbox.writeFile(`${sandbox.repoPath}/${path}`, "synthetic runtime credential");
      commit(sandbox);
      if (kind === "intermediate") {
        rmSync(join(sandbox.repoPath, ".codex"), { recursive: true });
        commit(sandbox);
      }
      await expect(captureSourceCheckpoint({ sandbox, baseSha })).rejects.toBeInstanceOf(
        ReservedPathCheckpointError,
      );
      expect(git(sandbox, "for-each-ref", SOURCE_CHECKPOINT_REF)).toBe("");
    } finally {
      await sandbox.stop();
    }
  },
);

it.each(["unstaged", "staged", "committed", "merged", "reverted"])(
  "refuses %s edits to agent files the base already tracks, without naming them",
  async (placement) => {
    const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
    try {
      const paths = [
        ".claude/skills/example/run.mjs",
        ".codex/config.toml",
        "apps/web/.cursor/rules/style.md",
      ];
      for (const path of paths) await sandbox.writeFile(`${sandbox.repoPath}/${path}`, "tracked");
      commit(sandbox);
      const baseSha = await readSourceBase(sandbox);
      const branch = git(sandbox, "rev-parse", "--abbrev-ref", "HEAD");
      for (const path of paths) {
        git(sandbox, "reset", "-q", "--hard", baseSha);
        if (placement === "merged") git(sandbox, "checkout", "-q", "-B", "upstream", baseSha);
        await sandbox.writeFile(`${sandbox.repoPath}/${path}`, "edited");
        if (placement === "staged") git(sandbox, "add", "--", path);
        if (["committed", "merged", "reverted"].includes(placement)) commit(sandbox);
        if (placement === "reverted") git(sandbox, "revert", "--no-edit", "HEAD");
        if (placement === "merged") {
          git(sandbox, "checkout", "-q", branch);
          await sandbox.writeFile(`${sandbox.repoPath}/source.ts`, "safe source");
          commit(sandbox);
          git(sandbox, "merge", "-q", "--no-edit", "upstream");
        }
        const error = await captureSourceCheckpoint({
          sandbox,
          baseSha,
          sensitiveValues: ["unrelated-sensitive-fixture"],
        }).catch((caught: unknown) => caught);
        expect(error, path).toBeInstanceOf(ReservedPathCheckpointError);
        expect(String(error)).not.toContain(path);
        expect(git(sandbox, "for-each-ref", SOURCE_CHECKPOINT_REF)).toBe("");
      }
    } finally {
      await sandbox.stop();
    }
  },
);

it("allows unchanged reserved files from the base and their deliberate deletion", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    await sandbox.writeFile(`${sandbox.repoPath}/prompt.txt`, "trusted product fixture");
    await sandbox.writeFile(`${sandbox.repoPath}/auth.json`, "trusted public fixture");
    commit(sandbox);
    const baseSha = await readSourceBase(sandbox);
    rmSync(join(sandbox.repoPath, "prompt.txt"));
    await sandbox.writeFile(`${sandbox.repoPath}/source.ts`, "safe source");
    expect((await captureSourceCheckpoint({ sandbox, baseSha })).kind).toBe("bundle");
    expect(git(sandbox, "show", "HEAD:auth.json")).toBe("trusted public fixture");
  } finally {
    await sandbox.stop();
  }
});

it("leaves ignored runtime credentials outside the source checkpoint", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    const baseSha = await readSourceBase(sandbox);
    await sandbox.writeFile(`${sandbox.repoPath}/.gitignore`, ".codex/\nprompt.txt\n");
    await sandbox.writeFile(`${sandbox.repoPath}/.codex/auth.json`, "synthetic local credential");
    await sandbox.writeFile(`${sandbox.repoPath}/prompt.txt`, "synthetic private prompt");
    await sandbox.writeFile(`${sandbox.repoPath}/source.ts`, "safe source");
    const source = await captureSourceCheckpoint({ sandbox, baseSha });
    expect(source.kind).toBe("bundle");
    expect(git(sandbox, "ls-tree", "--name-only", "HEAD")).not.toContain(".codex");
    expect(git(sandbox, "ls-tree", "--name-only", "HEAD")).not.toContain("prompt.txt");
    expect(await sandbox.readFile(`${sandbox.repoPath}/prompt.txt`)).toBe(
      "synthetic private prompt",
    );
  } finally {
    await sandbox.stop();
  }
});

it.each([
  "raw",
  "url",
  "json",
  "intermediate",
  "prompt",
  "binary boundary",
  "filename",
  "commit message",
])("rejects known %s runtime material copied into otherwise safe source paths", async (kind) => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  const credential = 'synthetic-token/with "quotes" and\\slashes';
  const prompt = "Private task prompt\nwith workspace instructions";
  try {
    const baseSha = await readSourceBase(sandbox);
    const copied =
      kind === "url"
        ? encodeURIComponent(credential)
        : kind === "json"
          ? JSON.stringify(credential).slice(1, -1)
          : kind === "prompt"
            ? prompt
            : credential;
    await sandbox.writeFile(
      `${sandbox.repoPath}/${kind === "filename" ? `src/${credential}.ts` : "source.ts"}`,
      kind === "binary boundary"
        ? Buffer.concat([Buffer.alloc(65530, 0), Buffer.from(copied), Buffer.alloc(30, 0)])
        : kind === "filename" || kind === "commit message"
          ? "safe source"
          : `copied runtime: ${copied}\n`,
    );
    if (kind === "intermediate") {
      commit(sandbox);
      await sandbox.writeFile(`${sandbox.repoPath}/source.ts`, "safe replacement");
    }
    if (kind === "commit message") {
      git(sandbox, "add", "--all");
      git(sandbox, "commit", "-qm", credential);
    }
    let error: unknown;
    try {
      await captureSourceCheckpoint({
        sandbox,
        baseSha,
        sensitiveValues: [credential, prompt],
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(UnsafeRuntimeCheckpointError);
    expect(String(error)).not.toContain(credential);
    expect(String(error)).not.toContain("source.ts");
    expect(git(sandbox, "for-each-ref", SOURCE_CHECKPOINT_REF)).toBe("");
    if (kind !== "intermediate" && kind !== "commit message")
      expect(git(sandbox, "rev-parse", "HEAD")).toBe(baseSha);
    const privateFile = [...sandbox.files.entries()].find(([path]) =>
      path.endsWith("/sensitive.json"),
    );
    expect(privateFile?.[1].mode).toBe(0o600);
    expect(privateFile && existsSync(privateFile[0])).toBe(false);
    expect(JSON.stringify(sandbox.calls)).not.toContain(credential);
    expect(JSON.stringify(sandbox.calls)).not.toContain(prompt);
  } finally {
    await sandbox.stop();
  }
});

it("ignores short known values and preserves safe source with runtime matching enabled", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    const baseSha = await readSourceBase(sandbox);
    await sandbox.writeFile(`${sandbox.repoPath}/source.ts`, "safe code with abc in it\n");
    expect(
      (
        await captureSourceCheckpoint({
          sandbox,
          baseSha,
          sensitiveValues: ["abc", "synthetic-unrelated-secret"],
        })
      ).kind,
    ).toBe("bundle");
  } finally {
    await sandbox.stop();
  }
});

it("rejects malformed transport output rather than persisting a truncated checkpoint", async () => {
  const sandbox = new FakeSandbox();
  const sha = "a".repeat(40);
  sandbox.scriptExec("bash", [{ stream: "stdout", data: `BUNDLE\n${sha}\n100\nYWJj` }]);
  await expect(captureSourceCheckpoint({ sandbox, baseSha: sha })).rejects.toThrow(
    "invalid bundle",
  );
});

it("sanitizes private runtime-file transport failures and still removes the directory", async () => {
  const sandbox = new FakeSandbox();
  const secret = "synthetic-sensitive-transport-value";
  vi.spyOn(sandbox, "writeFile").mockRejectedValueOnce(new Error(secret));
  const error = await captureSourceCheckpoint({
    sandbox,
    baseSha: "a".repeat(40),
    sensitiveValues: [secret],
  }).catch((failure: unknown) => failure);
  expect(error).toMatchObject({
    message: "Could not preserve the source checkpoint.",
    failure: { kind: "runtime-values", errorName: "Error" },
  });
  expect(JSON.stringify(error)).not.toContain(secret);
  expect(sandbox.calls.at(-1)?.cmd).toBe("rm");
  expect(JSON.stringify(sandbox.calls)).not.toContain(secret);
});

it.each([
  ["a code-defined class name", "TimeoutError", "TimeoutError"],
  ["no free-form name", "Timeout: synthetic-provider-echo", undefined],
])("identifies a lost capture command by %s", async (_, name, errorName) => {
  const sandbox = new FakeSandbox();
  const secret = "synthetic-provider-echo";
  const exec = sandbox.exec.bind(sandbox);
  vi.spyOn(sandbox, "exec").mockImplementation(async (cmd, args, opts) => {
    if (cmd !== "bash") return exec(cmd, args, opts);
    throw Object.assign(new Error(secret), { name });
  });
  const error = await captureSourceCheckpoint({ sandbox, baseSha: "a".repeat(40) }).catch(
    (failure: unknown) => failure,
  );
  expect(error).toMatchObject({ message: "Could not preserve the source checkpoint." });
  expect((error as { failure: unknown }).failure).toEqual({ kind: "transport", errorName });
  expect(JSON.stringify(error)).not.toContain(secret);
});

it.each([
  [
    "the last step the script entered",
    "wallie-capture-step=history-paths\nfatal: synthetic-private-path\nwallie-capture-step=bundle\n",
    "bundle",
  ],
  [
    "an unrecognized step as unknown",
    "wallie-capture-step=bundle\nwallie-capture-step=synthetic-private-path\n",
    "unknown",
  ],
  ["absent step output as unknown", "fatal: synthetic-private-path\n", "unknown"],
])("reports %s and never the script's own output", async (_, stderr, step) => {
  const sandbox = new FakeSandbox();
  sandbox.scriptExec("bash", [{ stream: "stderr", data: stderr }], { exitCode: 1 });
  const error = await captureSourceCheckpoint({ sandbox, baseSha: "a".repeat(40) }).catch(
    (failure: unknown) => failure,
  );
  expect(error).toMatchObject({ message: "Could not preserve the source checkpoint." });
  expect((error as { failure: unknown }).failure).toEqual({ kind: "script", step, exitCode: 1 });
  expect(JSON.stringify(error)).not.toContain("synthetic-private-path");
});

it("names the capture step that cannot refresh a locked index", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    const baseSha = await readSourceBase(sandbox);
    // Another Git process owns the index, so capture cannot prove the checkout clean.
    writeFileSync(join(sandbox.repoPath, ".git/index.lock"), "");
    const capture = captureSourceCheckpoint({ sandbox, baseSha });
    await expect(capture).rejects.toThrow(/^Could not preserve the source checkpoint\.$/);
    await expect(capture).rejects.toMatchObject({
      failure: { kind: "script", step: "index-refresh", exitCode: 128 },
    });
  } finally {
    await sandbox.stop();
  }
});

it.each(["changed", "unchanged"] as const)(
  "captures %s source when the provider shell is a login shell with a failing logout hook",
  async (state) => {
    // E2B runs every command as `bash -l -c <cmd>`. Debian's stock
    // ~/.bash_logout runs clear_console, which writes a control sequence and
    // fails without a terminal; capture must not inherit that exit status.
    const home = mkdtempSync(join(tmpdir(), "wallie-login-home-"));
    writeFileSync(join(home, ".bash_logout"), "printf '\\033[3J'\nsh -c 'exit 1'\n");
    const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
    const loginShell = {
      repoPath: sandbox.repoPath,
      writeFile: sandbox.writeFile.bind(sandbox),
      exec: (cmd: string, args: string[], opts: SandboxExecOptions = {}) =>
        sandbox.exec("bash", ["-l", "-c", shellJoin(cmd, args)], {
          ...opts,
          env: { ...opts.env, HOME: home },
        }),
    };
    try {
      const baseSha = await readSourceBase(sandbox);
      if (state === "changed") await sandbox.writeFile(`${sandbox.repoPath}/plan.md`, "work\n");
      const checkpoint = await captureSourceCheckpoint({
        sandbox: loginShell,
        baseSha,
        sensitiveValues: ["login-shell-fixture-secret"],
      });
      expect(checkpoint.kind).toBe(state === "changed" ? "bundle" : "unchanged");
    } finally {
      await sandbox.stop();
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it.each(["working-tree", "committed"] as const)(
  "rejects %s recovery when scoped scratch cleanup cannot be verified",
  async (mode) => {
    const sandbox = new FakeSandbox();
    const baseSha = "a".repeat(40);
    const secret = "scoped-scratch-fixture-secret";
    sandbox.scriptExec("bash", [{ stream: "stdout", data: `UNCHANGED\n${baseSha}` }]);
    sandbox.scriptExec("rm", [{ stream: "stderr", data: secret }], { exitCode: 1 });
    const input = { sandbox, baseSha, scopedCredential: true as const, sensitiveValues: [secret] };
    const capture =
      mode === "committed"
        ? captureCommittedSourceCheckpoint({ ...input, headSha: "b".repeat(40) })
        : captureSourceCheckpoint(input);

    await expect(capture).rejects.toMatchObject({
      name: "ScopedCredentialCleanupError",
      message: "Could not verify cleanup of the scoped credential in the sandbox.",
    });
    expect([...sandbox.files].find(([path]) => path.endsWith("/sensitive.json"))?.[1].mode).toBe(
      0o600,
    );
    expect(JSON.stringify(sandbox.calls)).not.toContain(secret);
  },
);

it("keeps the 4 MiB bundle limit without discarding oversized source", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    const baseSha = await readSourceBase(sandbox);
    const bytes = randomBytes(MAX_SOURCE_CHECKPOINT_BYTES + 128 * 1024);
    await sandbox.writeFile(`${sandbox.repoPath}/oversized.bin`, bytes);
    const capture = captureSourceCheckpoint({ sandbox, baseSha });
    await expect(capture).rejects.toThrow("Source checkpoint exceeds 4 MiB.");
    await expect(capture).rejects.toMatchObject({
      failure: { kind: "script", step: "bundle-size", exitCode: 42 },
    });
    expect(existsSync(join(sandbox.repoPath, "oversized.bin"))).toBe(true);
    expect(git(sandbox, "rev-parse", "HEAD")).not.toBe(baseSha);
  } finally {
    await sandbox.stop();
  }
});

const lfsPointer = (oid: string) =>
  `version https://git-lfs.github.com/spec/v1\noid sha256:${oid.repeat(64)}\nsize 12345\n`;

it.each(["new", "modified", "intermediate", "legacy"])(
  "rejects a %s LFS pointer whose payload cannot be restored from the Git bundle",
  async (kind) => {
    const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
    const commit = async () => {
      expect(await (await sandbox.exec("git", ["add", "--all"])).exitCode).toBe(0);
      expect(await (await sandbox.exec("git", ["commit", "-qm", "Pointer change"])).exitCode).toBe(
        0,
      );
    };
    try {
      if (kind === "modified") {
        await sandbox.writeFile(`${sandbox.repoPath}/asset.bin`, lfsPointer("a"));
        await commit();
      }
      const baseSha = await readSourceBase(sandbox);
      const pointer =
        kind === "legacy"
          ? lfsPointer("b").replace("git-lfs.github.com", "hawser.github.com")
          : lfsPointer("b");
      await sandbox.writeFile(`${sandbox.repoPath}/asset.bin`, pointer);
      if (kind === "intermediate") {
        await commit();
        await sandbox.writeFile(`${sandbox.repoPath}/asset.bin`, "ordinary replacement");
      }
      await expect(captureSourceCheckpoint({ sandbox, baseSha })).rejects.toThrow(
        "Changed Git LFS files",
      );
      expect(await sandbox.readFile(`${sandbox.repoPath}/asset.bin`)).toBe(
        kind === "intermediate" ? "ordinary replacement" : pointer,
      );
    } finally {
      await sandbox.stop();
    }
  },
);

it("allows unchanged LFS pointers already present in the original base", async () => {
  const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
  try {
    await sandbox.writeFile(`${sandbox.repoPath}/asset.bin`, lfsPointer("a"));
    await (
      await sandbox.exec("git", ["add", "--all"])
    ).exitCode;
    await (
      await sandbox.exec("git", ["commit", "-qm", "Original pointer"])
    ).exitCode;
    const baseSha = await readSourceBase(sandbox);
    await sandbox.writeFile(`${sandbox.repoPath}/ordinary.txt`, "source");
    expect((await captureSourceCheckpoint({ sandbox, baseSha })).kind).toBe("bundle");
  } finally {
    await sandbox.stop();
  }
});

it.each(["new", "advanced", "intermediate", "unchanged", "ignored dirty"])(
  "checks %s submodule source independently of the superproject bundle",
  async (kind) => {
    const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
    const submodule = new FakeSandbox(undefined, { passthroughExec: true });
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    const commit = (cwd: string) => {
      git(cwd, "add", "--all");
      git(
        cwd,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-qm",
        "Fixture change",
      );
    };
    try {
      let baseSha = await readSourceBase(sandbox);
      git(
        sandbox.repoPath,
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        submodule.repoPath,
        "payload",
      );
      if (kind === "ignored dirty")
        git(sandbox.repoPath, "config", "-f", ".gitmodules", "submodule.payload.ignore", "all");
      if (kind !== "new") {
        commit(sandbox.repoPath);
        baseSha = await readSourceBase(sandbox);
      }
      const modulePath = join(sandbox.repoPath, "payload");
      const originalModuleHead = git(modulePath, "rev-parse", "HEAD");
      if (kind === "advanced" || kind === "intermediate") {
        writeFileSync(join(modulePath, "new-payload.txt"), "local-only submodule source");
        commit(modulePath);
        if (kind === "intermediate") {
          commit(sandbox.repoPath);
          git(modulePath, "checkout", originalModuleHead);
          commit(sandbox.repoPath);
        }
      } else if (kind === "unchanged") {
        await sandbox.writeFile(`${sandbox.repoPath}/ordinary.txt`, "superproject edit");
      } else if (kind === "ignored dirty") {
        writeFileSync(join(modulePath, "new-payload.txt"), "hidden untracked submodule source");
        expect(git(sandbox.repoPath, "status", "--porcelain")).toBe("");
      }
      if (kind === "unchanged") {
        expect((await captureSourceCheckpoint({ sandbox, baseSha })).kind).toBe("bundle");
      } else {
        await expect(captureSourceCheckpoint({ sandbox, baseSha })).rejects.toThrow(
          kind === "ignored dirty" ? "Could not preserve" : "Changed Git submodules",
        );
      }
    } finally {
      await sandbox.stop();
      await submodule.stop();
    }
  },
);
