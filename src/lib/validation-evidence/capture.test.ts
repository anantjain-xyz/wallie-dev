import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AttemptHandoffError,
  VALIDATION_COMMAND_TAIL_MS,
  ValidationDiagnosticError,
} from "@/lib/pipeline/attempt-handoff";
import type { SandboxHandle } from "@/lib/sandbox/types";
import { shellQuote } from "@/lib/sandbox/command";
import { renderRunEnvironmentFile } from "@/lib/pipeline/run-environment";

import { latestRoutine, migrationSources } from "../../../test/support/migration-sql";
import {
  captureValidationEvidence,
  MAX_VISUAL_PROOF_TOTAL_BYTES,
  MAX_VISUAL_PROOFS,
  redactValidationText,
} from "./capture";
import { MAX_VALIDATION_COMMAND_TIMEOUT_SECONDS, validationPlanSchema } from "./contracts";
import {
  MAX_VISUAL_PROOF_BYTES,
  MAX_VISUAL_PROOF_HEIGHT,
  MAX_VISUAL_PROOF_WIDTH,
} from "./screenshot-png";
import {
  pinValidationPlan,
  prepareValidationPlan,
  readValidationPlan,
  validationPlanPath,
} from "./plan";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function fixture(commands?: unknown[], env?: Record<string, string>) {
  const directory = await mkdtemp(join(tmpdir(), "wallie-evidence-unit-"));
  directories.push(directory);
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: directory, encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q");
  await writeFile(join(directory, "source.txt"), "original\n");
  const plan = validationPlanSchema.parse({ version: 1, commands: commands ?? [] });
  git("add", ".");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "commit",
    "-qm",
    "fixture",
  );
  const sha = git("rev-parse", "HEAD");
  const sandbox: SandboxHandle = {
    id: "unit-local",
    repoPath: directory,
    exec: async (command, args, opts) => {
      const child = spawn(command, args, {
        cwd: opts?.cwd ?? directory,
        env: { ...process.env, ...env, ...opts?.env },
        signal: opts?.signal,
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      const exitCode = new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? 1));
      });
      return {
        exitCode,
        output: async () => {
          await exitCode;
          return { stdout, stderr };
        },
        logs: async function* () {},
        kill: async (signal) => {
          child.kill(signal);
        },
      };
    },
    readFile: async (path) => {
      try {
        return await readFile(path, "utf8");
      } catch {
        return null;
      }
    },
    writeFile: async (path, data) => {
      await writeFile(path, data);
    },
    stop: async () => {},
  };
  return { sandbox, sha, directory, git, plan };
}

const command = (key: string, script: string, reports: unknown[] = []) => ({
  key,
  command: script,
  timeoutSeconds: 10,
  reports,
});
const report = { key: "results", path: "results.txt", kind: "report", required: true };

describe("trusted validation capture", { timeout: 20_000 }, () => {
  it("persists and executes credential references unchanged while redacting their output", async () => {
    const secret = "synthetic-credential-123456789";
    const script = `
      console.log(process.env.API_KEY);
      require('node:fs').writeFileSync(process.env.WALLIE_EVIDENCE_DIR + '/results.txt', process.env.API_KEY);
    `;
    const validationCommand = `API_KEY="$WALLIE_TEST_KEY" node -e ${shellQuote(script)}`;
    const { sandbox, sha, git, plan } = await fixture(
      [command("unit", validationCommand, [report])],
      { WALLIE_TEST_KEY: secret },
    );
    const runId = randomUUID();
    const path = validationPlanPath(runId);
    directories.push(path);
    await sandbox.writeFile(path, JSON.stringify(plan));
    const treeSha = git("rev-parse", "HEAD^{tree}");
    const rpc = vi.fn(async () => ({
      data: { run_id: runId, commit_sha: sha, validation_tree_sha: treeSha, plan },
      error: null,
    }));
    const { plan: pinned } = await pinValidationPlan({
      admin: { rpc } as never,
      sandbox,
      runId,
      commitSha: sha,
      secrets: [secret],
    });
    const captured = await captureValidationEvidence({
      sandbox,
      commitSha: sha,
      plan: pinned,
      secrets: [secret],
    });
    expect(rpc).toHaveBeenCalledWith("pin_session_validation_plan", {
      p_run_id: runId,
      p_commit_sha: sha,
      p_validation_tree_sha: treeSha,
      p_plan: plan,
    });
    expect(captured.records[0]).toMatchObject({
      command: validationCommand,
      status: "passed",
      commitSha: sha,
      treeSha,
      reportKeys: ["unit/results"],
    });
    expect(captured.assets.map((asset) => asset.bytes.toString().trim())).toEqual([
      "[REDACTED]",
      "[REDACTED]",
    ]);
  });

  it.each([
    'API_KEY="$API_KEY" pnpm test',
    "GITHUB_TOKEN=$GITHUB_TOKEN pnpm test",
    "TOKEN=\"${TOKEN}\" PASSWORD='$PASSWORD' pnpm test",
    'curl -H "Authorization: Bearer $TOKEN" https://example.test',
    "curl -H 'Authorization: ${TOKEN}' https://example.test",
    'curl -H "X-Api-Key: $API_KEY" https://example.test',
    'curl "https://example.test/?token=$TOKEN"',
    "TOKEN=${TOKEN:-} pnpm test",
    'npm config set "//registry.npmjs.org/:_authToken=${NPM_TOKEN}"',
  ])("accepts literal credential references in the plan: %s", async (script) => {
    const { sandbox, plan } = await fixture([command("unit", script)]);
    const runId = randomUUID();
    const path = validationPlanPath(runId);
    directories.push(path);
    await sandbox.writeFile(path, JSON.stringify(plan));
    expect(await readValidationPlan({ sandbox, runId, secrets: [] })).toEqual(plan);
  });

  it.each([
    "TOKEN=literal-credential pnpm test",
    'TOKEN="$TOKEN" PASSWORD=literal-credential pnpm test',
    'TOKEN="$TOKEN"literal-credential pnpm test',
    "TOKEN=${TOKEN:-literal-credential} pnpm test",
    'curl -H "X-Api-Key: literal-credential" https://example.test',
    'curl "https://example.test/?token=$TOKEN-literal-credential"',
    'curl -H "Authorization: Bearer literal-credential" https://example.test',
    'TOKEN="$TOKEN" echo ghp_fixturecredential123456789',
  ])("rejects literal credentials mixed with references in the plan: %s", async (script) => {
    const { sandbox, plan } = await fixture([command("unit", script)]);
    const runId = randomUUID();
    const path = validationPlanPath(runId);
    directories.push(path);
    await sandbox.writeFile(path, JSON.stringify(plan));
    await expect(readValidationPlan({ sandbox, runId, secrets: [] })).rejects.toThrow(
      "Validation plan contains sensitive material.",
    );
  });

  it("executes the frozen run plan even if its temporary file changes after persistence", async () => {
    const { sandbox, sha, git } = await fixture();
    const runId = randomUUID();
    const path = validationPlanPath(runId);
    directories.push(path);
    const original = { version: 1, commands: [command("tests", "printf frozen")] };
    await sandbox.writeFile(path, JSON.stringify(original));
    const rpc = vi.fn(async () => {
      await sandbox.writeFile(
        path,
        JSON.stringify({ version: 1, commands: [command("tests", "exit 1")] }),
      );
      return {
        data: {
          run_id: runId,
          commit_sha: sha,
          validation_tree_sha: git("rev-parse", "HEAD^{tree}"),
          plan: original,
        },
        error: null,
      };
    });
    const { plan } = await pinValidationPlan({
      admin: { rpc } as never,
      sandbox,
      runId,
      commitSha: sha,
      secrets: [],
    });
    const captured = await captureValidationEvidence({ sandbox, commitSha: sha, plan });
    expect(rpc).toHaveBeenCalledWith("pin_session_validation_plan", {
      p_run_id: runId,
      p_commit_sha: sha,
      p_validation_tree_sha: captured.treeSha,
      p_plan: original,
    });
    expect(captured.records[0]).toMatchObject({
      command: "printf frozen",
      status: "passed",
      commitSha: sha,
    });
    expect(captured.assets[0].bytes.toString()).toBe("frozen");
    expect(git("status", "--porcelain")).toBe("");
  });
  it("isolates parallel run plans without adding files to either source checkpoint", async () => {
    const { sandbox, sha, directory, git } = await fixture();
    const runs = [randomUUID(), randomUUID()];
    for (const runId of runs) directories.push(validationPlanPath(runId));
    await Promise.all(
      runs.map(async (runId, index) => {
        await prepareValidationPlan(sandbox, runId);
        await sandbox.writeFile(
          validationPlanPath(runId),
          JSON.stringify({ version: 1, commands: [command("tests", `printf run-${index}`)] }),
        );
      }),
    );
    await mkdir(join(directory, ".wallie"));
    await writeFile(
      join(directory, ".wallie/validation-evidence.json"),
      JSON.stringify({ version: 1, commands: [command("legacy", "exit 1")] }),
    );
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-qm",
      "Legacy manifest is ignored",
    );
    const commitSha = git("rev-parse", "HEAD");
    expect(commitSha).not.toBe(sha);
    const evidence = await Promise.all(
      runs.map(async (runId) =>
        captureValidationEvidence({
          sandbox,
          commitSha,
          plan: await readValidationPlan({ sandbox, runId, secrets: [] }),
        }),
      ),
    );
    expect(evidence.map((result) => result.assets[0].bytes.toString())).toEqual(["run-0", "run-1"]);
    expect(
      evidence.every(
        (result) =>
          result.records[0].commitSha === commitSha && result.records[0].status === "passed",
      ),
    ).toBe(true);
    expect(git("status", "--porcelain")).toBe("");
    expect(git("rev-parse", "HEAD")).toBe(commitSha);
    expect(git("ls-files")).not.toContain("wallie-validation-plan-");
  });

  it.each(["missing", "symlink", "oversized", "invalid", "credential"])(
    "rejects a %s run plan before execution",
    async (kind) => {
      const { sandbox, directory } = await fixture();
      const runId = randomUUID();
      const path = validationPlanPath(runId);
      directories.push(path);
      if (kind === "symlink") await symlink(join(directory, "source.txt"), path);
      if (kind === "oversized") await writeFile(path, " ".repeat(65537));
      if (kind === "invalid") await writeFile(path, '{"version":1,"commands":[],"passed":true}');
      if (kind === "credential")
        await writeFile(
          path,
          JSON.stringify({
            version: 1,
            commands: [command("tests", "echo private-fixture-credential")],
          }),
        );
      await expect(
        readValidationPlan({ sandbox, runId, secrets: ["private-fixture-credential"] }),
      ).rejects.toThrow(/Validation plan/);
    },
  );

  it("starts a retry with an empty plan instead of inheriting an earlier run", async () => {
    const { sandbox } = await fixture();
    const previous = randomUUID();
    const retry = randomUUID();
    directories.push(validationPlanPath(previous), validationPlanPath(retry));
    await sandbox.writeFile(
      validationPlanPath(previous),
      JSON.stringify({ version: 1, commands: [command("tests", "false")] }),
    );
    await prepareValidationPlan(sandbox, retry);
    expect(await readValidationPlan({ sandbox, runId: retry, secrets: [] })).toEqual({
      version: 1,
      commands: [],
    });
  });
  it.each(["worktree", "index", "info", "HEAD", "literal-unspecified", "literal-unset"])(
    "rejects masking content filters from %s attributes before validation or Git filtering",
    async (location) => {
      const { sandbox, plan, directory, git } = await fixture([
        command("unit", 'test "$(cat source.txt)" = modified'),
      ]);
      const filterName = location.startsWith("literal-")
        ? location.slice("literal-".length)
        : "mask";
      git(
        "config",
        `filter.${filterName}.clean`,
        'printf "called\\n" >> .git/filter-ran; sed s/modified/original/g',
      );
      await writeFile(join(directory, ".gitattributes"), `source.txt filter=${filterName}\n`);
      git("add", ".gitattributes");
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "-qm",
        "Masked content fixture",
      );
      const sha = git("rev-parse", "HEAD");
      await writeFile(join(directory, "source.txt"), "modified\n");
      expect(git("status", "--porcelain")).toBe("");
      if (location === "index") {
        await writeFile(join(directory, ".gitattributes"), "");
      } else if (location === "info") {
        await writeFile(join(directory, ".gitattributes"), "");
        git("add", ".gitattributes");
        await writeFile(join(directory, ".git/info/attributes"), "source.txt filter=mask\n");
      } else if (location === "HEAD") {
        await writeFile(join(directory, ".gitattributes"), "");
        git("add", ".gitattributes");
        await rm(join(directory, ".gitattributes"));
      }
      await rm(join(directory, ".git/filter-ran"), { force: true });
      await expect(captureValidationEvidence({ sandbox, plan, commitSha: sha })).rejects.toThrow(
        "Validation evidence collection failed.",
      );
      expect(await sandbox.readFile(join(directory, ".git/filter-ran"))).toBeNull();
    },
  );

  it("uses the run plan and actual checkpoint despite Git replacement refs", async () => {
    const { sandbox, plan, sha, directory, git } = await fixture([
      command("unit", "printf original"),
    ]);
    await writeFile(join(directory, "source.txt"), "replacement");
    git("add", "source.txt");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-qm",
      "Replacement object",
    );
    const replacement = git("rev-parse", "HEAD");
    git("checkout", "--detach", sha);
    git("replace", sha, replacement);
    expect(git("show", "HEAD:source.txt")).toBe("replacement");
    const captured = await captureValidationEvidence({ sandbox, plan, commitSha: sha });
    expect(captured.records[0]).toMatchObject({
      command: "printf original",
      status: "passed",
      commitSha: sha,
      finalCommitSha: sha,
    });
    expect(captured.assets[0].bytes.toString()).toBe("original");
  });

  it("rejects same-size source edits concealed by repository stat-trust settings", async () => {
    const { sandbox, plan, sha, directory, git } = await fixture([
      command("unit", "printf passed"),
    ]);
    const path = join(directory, "source.txt");
    const timestamp = new Date("2020-01-01T00:00:00Z");
    await utimes(path, timestamp, timestamp);
    git("add", "source.txt");
    git("config", "core.trustctime", "false");
    git("config", "core.checkStat", "minimal");
    await writeFile(path, "changed!\n");
    await utimes(path, timestamp, timestamp);
    expect(git("status", "--porcelain")).toBe("");
    await expect(captureValidationEvidence({ sandbox, plan, commitSha: sha })).rejects.toThrow(
      "Validation checkpoint changed before execution.",
    );
  });

  it("does not invent execution for an empty plan", async () => {
    const { sandbox, plan, sha } = await fixture();
    const captured = await captureValidationEvidence({ sandbox, plan, commitSha: sha });
    expect(captured.records).toEqual([]);
    expect(captured.assets.filter((asset) => asset.kind !== "log")).toEqual([]);
    expect(captured.treeSha).toMatch(/^[a-f0-9]{40}$/);
  });

  it("records real execution, exact git identity and redacted durable text", async () => {
    const secret = "synthetic-credential-123456789";
    const { sandbox, plan, sha } = await fixture([
      command(
        "unit",
        `printf 'success ${secret}' ; printf 'report ${secret}' > "$WALLIE_EVIDENCE_DIR/results.txt"`,
        [report],
      ),
    ]);
    const captured = await captureValidationEvidence({
      sandbox,
      plan,
      commitSha: sha,
      secrets: [secret],
    });
    expect(captured.records[0]).toMatchObject({
      key: "unit",
      provenance: "harness",
      status: "passed",
      exitCode: 0,
      commitSha: sha,
      finalCommitSha: sha,
      treeSha: captured.treeSha,
      finalTreeSha: captured.treeSha,
      reportKeys: ["unit/results"],
      missingRequiredReports: [],
    });
    expect(captured.records[0].command).not.toContain(secret);
    expect(captured.assets).toHaveLength(2);
    expect(captured.assets.find((asset) => asset.key === "unit/results")?.bytes.toString()).toBe(
      "report [REDACTED]",
    );
    expect(JSON.stringify(captured)).not.toContain(secret);
  });

  it("never passes failed commands, missing reports or timed out execution", async () => {
    const { sandbox, plan, sha } = await fixture([
      command("failure", "exit 7"),
      command("missing", "true", [report]),
      { ...command("timeout", "sleep 10"), timeoutSeconds: 1 },
    ]);
    const captured = await captureValidationEvidence({ sandbox, plan, commitSha: sha });
    expect(captured.records.map((record) => record.status)).toEqual(["failed", "failed", "error"]);
    expect(captured.records[0].exitCode).toBe(7);
    expect(captured.records[1].missingRequiredReports).toEqual(["missing/results"]);
  });

  it("settles a timeout even when a detached descendant keeps its output pipes open", async () => {
    const pidDirectory = await mkdtemp(join(tmpdir(), "wallie-evidence-descendant-"));
    directories.push(pidDirectory);
    const pidPath = join(pidDirectory, "pid");
    const script = `
      const fs = require('node:fs');
      const {spawn} = require('node:child_process');
      const child = spawn(process.execPath, ['-e','setTimeout(()=>{},30000)'], {detached:true,stdio:'inherit'});
      fs.writeFileSync(${JSON.stringify(pidPath)}, String(child.pid));
      child.unref();
      setTimeout(()=>{},30000);
    `;
    const { sandbox, plan, sha } = await fixture([
      { ...command("detached", `node -e ${shellQuote(script)}`, [report]), timeoutSeconds: 1 },
    ]);
    const started = performance.now();
    try {
      const captured = await captureValidationEvidence({ sandbox, plan, commitSha: sha });
      expect(performance.now() - started).toBeLessThan(10_000);
      expect(captured.records[0]).toMatchObject({
        status: "error",
        exitCode: null,
        missingRequiredReports: ["detached/results"],
      });
      expect(captured.assets.filter((asset) => asset.kind !== "log")).toEqual([]);
    } finally {
      // A setsid descendant escapes the command's process group. In production
      // the provider sandbox teardown owns it; this local adapter must reap it.
      const pid = Number(await readFile(pidPath, "utf8").catch(() => ""));
      if (Number.isSafeInteger(pid) && pid > 0) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          /* Already exited. */
        }
      }
    }
  });

  it("ends the validation process group when the outer phase expires first", async () => {
    const scratch = await mkdtemp(join(tmpdir(), "wallie-evidence-cancel-"));
    directories.push(scratch);
    const pidPath = join(scratch, "pid");
    const { sandbox, plan, sha } = await fixture([
      {
        ...command("cancel", `sleep 30 & echo $! > ${shellQuote(pidPath)}; wait`),
        timeoutSeconds: 30,
      },
    ]);
    const phase = new AbortController();
    const reason = new AttemptHandoffError("validation_timeout");
    const timings = vi.fn().mockResolvedValue(undefined);
    const operation = captureValidationEvidence({
      sandbox,
      plan,
      commitSha: sha,
      signal: phase.signal,
      handoff: { timings, deadlineMs: Date.now() + 60_000 },
    });
    const outcome = expect(operation).rejects.toBe(reason);
    let pid: number | undefined;
    try {
      pid = await vi.waitFor(
        async () => {
          const startedPid = Number(await readFile(pidPath, "utf8"));
          expect(startedPid).toBeGreaterThan(0);
          return startedPid;
        },
        { timeout: 6_000 },
      );
      phase.abort(reason);
      await outcome;
      await vi.waitFor(
        () => {
          const child = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
          expect(child.stdout.trim()).toMatch(/^(?:Z\S*)?$/);
        },
        { timeout: 3_000 },
      );
      expect(timings).toHaveBeenCalledWith("command", 1, { outcome: "timeout" }, undefined);
    } finally {
      phase.abort(reason);
      if (pid) spawnSync("kill", ["-KILL", String(pid)], { stdio: "ignore" });
    }
  });

  it("separates a command's own timeout from the end of the validation runway", async () => {
    const { sandbox, plan, sha } = await fixture([
      { ...command("slow", "sleep 10"), timeoutSeconds: 1 },
    ]);
    const timings = vi.fn().mockResolvedValue(undefined);
    await expect(
      captureValidationEvidence({
        sandbox,
        plan,
        commitSha: sha,
        handoff: { timings, deadlineMs: Date.now() + 10 * 60_000 },
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof AttemptHandoffError &&
        error.code === "validation_timeout" &&
        error.diagnostic?.stage === "commands" &&
        error.diagnostic.failure === "command_timeout" &&
        error.diagnostic.path === "commands.0.timeoutSeconds" &&
        error.message ===
          "Wallie validation exceeded its deadline. Diagnostic: stage=commands failure=command_timeout path=commands.0.timeoutSeconds.",
    );
    expect(timings).toHaveBeenLastCalledWith("command", 1, { outcome: "timeout" }, undefined);

    // The declared cap is five minutes, but only two seconds of runway remain.
    const clipped = await fixture([
      { ...command("first", "true"), timeoutSeconds: 300 },
      { ...command("slow", "sleep 30"), timeoutSeconds: 300 },
    ]);
    timings.mockClear();
    const started = performance.now();
    await expect(
      captureValidationEvidence({
        sandbox: clipped.sandbox,
        plan: clipped.plan,
        commitSha: clipped.sha,
        handoff: { timings, deadlineMs: Date.now() + VALIDATION_COMMAND_TAIL_MS + 3_000 },
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof AttemptHandoffError &&
        error.code === "insufficient_runway" &&
        error.diagnostic === undefined,
    );
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(timings.mock.calls.map(([, ordinal, entry]) => [ordinal, entry])).toEqual([
      [1, { budgetMs: 300_000 }],
      [1, { outcome: "completed" }],
      [2, { budgetMs: 300_000 }],
      [2, { outcome: "insufficient_runway" }],
    ]);
  });

  it("reports insufficient runway without starting a command that launches after the cutoff", async () => {
    const scratch = await mkdtemp(join(tmpdir(), "wallie-evidence-late-"));
    directories.push(scratch);
    const marker = join(scratch, "started");
    const { sandbox, plan, sha } = await fixture([
      { ...command("late", `touch ${shellQuote(marker)}`), timeoutSeconds: 300 },
    ]);
    const slowLaunch: typeof sandbox = {
      ...sandbox,
      exec: async (cmd, args, opts) => {
        if (args[2]?.startsWith("{")) await new Promise((resolve) => setTimeout(resolve, 2_500));
        return sandbox.exec(cmd, args, opts);
      },
    };
    const timings = vi.fn().mockResolvedValue(undefined);
    await expect(
      captureValidationEvidence({
        sandbox: slowLaunch,
        plan,
        commitSha: sha,
        handoff: { timings, deadlineMs: Date.now() + VALIDATION_COMMAND_TAIL_MS + 2_000 },
      }),
    ).rejects.toMatchObject({ code: "insufficient_runway" });
    expect(await readFile(marker, "utf8").catch(() => null)).toBeNull();
  });

  it("invalidates earlier success when a later command edits tracked source", async () => {
    const { sandbox, plan, sha } = await fixture([
      command("before", "test -f source.txt"),
      command("edit", "printf changed >> source.txt"),
    ]);
    const captured = await captureValidationEvidence({ sandbox, plan, commitSha: sha });
    expect(captured.records.map((record) => record.status)).toEqual(["stale", "stale"]);
  });

  it("invalidates evidence for new untracked files or a later commit", async () => {
    const { sandbox, plan, sha } = await fixture([
      command("new", "printf changed > new-source.txt"),
    ]);
    expect(
      (await captureValidationEvidence({ sandbox, plan, commitSha: sha })).records[0].status,
    ).toBe("stale");
  });

  it.each(["--assume-unchanged", "--skip-worktree"])(
    "rejects source edits hidden by %s",
    async (flag) => {
      const { sandbox, plan, sha } = await fixture([
        command("before", "test -f source.txt"),
        command("hidden", `git update-index ${flag} source.txt; printf changed >> source.txt`),
      ]);
      const captured = await captureValidationEvidence({ sandbox, plan, commitSha: sha });
      expect(captured.records.map((record) => record.status)).toEqual(["stale", "stale"]);
    },
  );

  it("rejects a different checkpoint before executing commands", async () => {
    const { sandbox, plan } = await fixture([command("marker", "touch should-not-run")]);
    await expect(
      captureValidationEvidence({ sandbox, plan, commitSha: "a".repeat(40) }),
    ).rejects.toThrow("Validation checkpoint changed before execution.");
  });

  it("does not replay reports from previous commands and rejects symlinks/binary screenshots", async () => {
    const { sandbox, plan, sha } = await fixture([
      command("first", 'printf report > "$WALLIE_EVIDENCE_DIR/results.txt"', [report]),
      command("replay", "true", [report]),
      command("symlink", 'ln -s /etc/passwd "$WALLIE_EVIDENCE_DIR/results.txt"', [report]),
      command("binary", 'printf "\\000binary" > "$WALLIE_EVIDENCE_DIR/results.txt"', [report]),
      command("screenshot", 'printf image > "$WALLIE_EVIDENCE_DIR/results.txt"', [
        { ...report, kind: "screenshot" },
      ]),
    ]);
    const captured = await captureValidationEvidence({ sandbox, plan, commitSha: sha });
    expect(captured.records.map((record) => record.status)).toEqual([
      "passed",
      "failed",
      "failed",
      "failed",
      "failed",
    ]);
    expect(captured.assets.filter((asset) => asset.required)).toHaveLength(1);
  });

  it("does not leak GIT_NO_REPLACE_OBJECTS into validation commands while keeping probes immune", async () => {
    const checkReplacement = `
      if (process.env.GIT_NO_REPLACE_OBJECTS) process.exit(2);
      const { spawnSync } = require('node:child_process');
      const out = spawnSync('git', ['show', 'HEAD:source.txt'], { encoding: 'utf8' });
      if (out.status !== 0 || out.stdout !== 'replacement') process.exit(3);
      process.stdout.write(out.stdout);
    `;
    const { sandbox, plan, sha, directory, git } = await fixture([
      command("unit", `node -e ${shellQuote(checkReplacement)}`),
    ]);
    const originalTree = git("rev-parse", `${sha}^{tree}`);
    await writeFile(join(directory, "source.txt"), "replacement");
    git("add", "source.txt");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-qm",
      "Replacement object",
    );
    const replacement = git("rev-parse", "HEAD");
    git("checkout", "--detach", sha);
    git("replace", sha, replacement);
    expect(git("show", "HEAD:source.txt")).toBe("replacement");
    const captured = await captureValidationEvidence({ sandbox, plan, commitSha: sha });
    expect(captured.treeSha).toBe(originalTree);
    expect(captured.records[0]).toMatchObject({
      status: "passed",
      exitCode: 0,
      commitSha: sha,
      treeSha: originalTree,
      finalCommitSha: sha,
      finalTreeSha: originalTree,
    });
    expect(captured.assets[0].bytes.toString()).toBe("replacement");
  });

  it("runs validation commands with the staged workspace secrets and redacts their values", async () => {
    const secret = "validation-db-password-5531";
    const { sandbox, plan, sha } = await fixture([
      command(
        "env",
        'printf "%s|%s|%s" "$APP_DB_PASSWORD" "${WALLIE_RUN_ENV_FILE-unset}" "$(basename "$WALLIE_EVIDENCE_DIR")" | tee "$WALLIE_EVIDENCE_DIR/results.txt"',
        [report],
      ),
    ]);
    const environmentDirectory = await mkdtemp(join(tmpdir(), "wallie-run-env-capture-"));
    directories.push(environmentDirectory);
    const runEnvironmentPath = join(environmentDirectory, "env");
    await writeFile(
      runEnvironmentPath,
      renderRunEnvironmentFile({
        entries: [["APP_DB_PASSWORD", secret]],
        names: ["APP_DB_PASSWORD"],
        reserved: [],
        values: [secret],
      }),
      { mode: 0o600 },
    );

    const captured = await captureValidationEvidence({
      sandbox,
      plan,
      commitSha: sha,
      secrets: [secret],
      runEnvironmentPath,
    });

    expect(captured.records[0]).toMatchObject({ status: "passed", exitCode: 0 });
    const results = captured.assets.find((asset) => asset.key === "env/results")?.bytes.toString();
    expect(results).toMatch(/^\[REDACTED\]\|unset\|wallie-validation-/);
    expect(JSON.stringify(captured)).not.toContain(secret);
  });

  it("runs validation commands without workspace secrets when none are staged", async () => {
    const { sandbox, plan, sha } = await fixture([
      command("env", 'test -z "${APP_DB_PASSWORD+x}" && test -z "${WALLIE_RUN_ENV_FILE+x}"'),
    ]);
    const captured = await captureValidationEvidence({ sandbox, plan, commitSha: sha });
    expect(captured.records[0]).toMatchObject({ status: "passed", exitCode: 0 });
  });

  it("discards oversized logs without leaking secrets or turning completed commands into errors", async () => {
    const secret = "synthetic-credential-123456789";
    const { sandbox, plan, sha } = await fixture([
      command("optional", "true", [{ ...report, required: false }]),
      command(
        "excess-pass",
        `node -e 'process.stdout.write("x".repeat(65530) + "${secret}" + "x".repeat(10000)); require("node:fs").writeFileSync(process.env.WALLIE_EVIDENCE_DIR + "/results.txt", "ok")'`,
        [report],
      ),
      command(
        "excess-fail",
        `node -e 'process.stdout.write("x".repeat(65530) + "${secret}" + "x".repeat(10000)); process.exit(3)'`,
      ),
    ]);
    const captured = await captureValidationEvidence({
      sandbox,
      plan,
      commitSha: sha,
      secrets: [secret],
    });
    expect(captured.records.map((record) => [record.key, record.status, record.exitCode])).toEqual([
      ["optional", "passed", 0],
      ["excess-pass", "passed", 0],
      ["excess-fail", "failed", 3],
    ]);
    expect(captured.assets.find((asset) => asset.key === "excess-pass/log")).toBeUndefined();
    expect(captured.assets.find((asset) => asset.key === "excess-fail/log")).toBeUndefined();
    expect(
      captured.assets.find((asset) => asset.key === "excess-pass/results")?.bytes.toString(),
    ).toBe("ok");
    expect(JSON.stringify(captured)).not.toContain(secret.slice(0, 6));
  });
});

describe("evidence contracts and redaction", () => {
  it("rejects duplicate identities, path traversal and unknown configuration", () => {
    expect(
      validationPlanSchema.safeParse({
        version: 1,
        commands: [command("x", "true"), command("x", "true")],
      }).success,
    ).toBe(false);
    expect(
      validationPlanSchema.safeParse({
        version: 1,
        commands: [command("x", "true", [{ ...report, path: "../secret" }])],
      }).success,
    ).toBe(false);
    expect(
      validationPlanSchema.safeParse({ version: 1, commands: [], assertions: "passed" }).success,
    ).toBe(false);
  });

  it("accepts command timeouts up to 86400 seconds and rejects values outside 1–86400", () => {
    expect(
      validationPlanSchema.safeParse({
        version: 1,
        commands: [
          { ...command("tests", "pnpm test"), timeoutSeconds: 340 },
          {
            ...command("long", "pnpm check"),
            timeoutSeconds: MAX_VALIDATION_COMMAND_TIMEOUT_SECONDS,
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      validationPlanSchema.safeParse({
        version: 1,
        commands: [{ ...command("zero", "true"), timeoutSeconds: 0 }],
      }).success,
    ).toBe(false);
    expect(
      validationPlanSchema.safeParse({
        version: 1,
        commands: [
          {
            ...command("over", "true"),
            timeoutSeconds: MAX_VALIDATION_COMMAND_TIMEOUT_SECONDS + 1,
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("attaches secret-free schema and RPC diagnostics when plan reading or pinning fails", async () => {
    const { sandbox, sha } = await fixture();
    const runId = randomUUID();
    const path = validationPlanPath(runId);
    directories.push(path);

    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        commands: [
          command("tests", "pnpm test"),
          {
            ...command("check-fast", "pnpm check:fast"),
            timeoutSeconds: MAX_VALIDATION_COMMAND_TIMEOUT_SECONDS + 1,
          },
        ],
      }),
    );
    await expect(readValidationPlan({ sandbox, runId, secrets: [] })).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ValidationDiagnosticError &&
        error.message === "Validation plan is invalid." &&
        error.diagnostic.stage === "plan" &&
        error.diagnostic.failure === "invalid_schema" &&
        error.diagnostic.path === "commands.1.timeoutSeconds" &&
        error.diagnostic.issue === "too_big",
    );

    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        commands: [],
        ghp_secret_field_never_echoed: true,
      }),
    );
    await expect(readValidationPlan({ sandbox, runId, secrets: [] })).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ValidationDiagnosticError &&
        error.diagnostic.stage === "plan" &&
        error.diagnostic.failure === "invalid_schema" &&
        error.diagnostic.issue === "unrecognized_keys" &&
        !JSON.stringify(error.diagnostic).includes("ghp_secret_field_never_echoed"),
    );

    await writeFile(path, "{invalid json");
    await expect(readValidationPlan({ sandbox, runId, secrets: [] })).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ValidationDiagnosticError &&
        error.diagnostic.stage === "plan" &&
        error.diagnostic.failure === "invalid_json",
    );

    await writeFile(path, JSON.stringify({ version: 1, commands: [command("tests", "true")] }));
    const rpc = vi.fn(async () => ({
      data: null,
      error: { code: "23514", message: "raw postgres detail with secret-value" },
    }));
    await expect(
      pinValidationPlan({
        admin: { rpc } as never,
        sandbox,
        runId,
        commitSha: sha,
        secrets: ["secret-value"],
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ValidationDiagnosticError &&
        error.message === "Validation plan could not be saved." &&
        error.diagnostic.stage === "plan" &&
        error.diagnostic.failure === "pin_rpc_failed" &&
        error.diagnostic.errorCode === "23514" &&
        !JSON.stringify(error.diagnostic).includes("secret-value"),
    );
  });

  it("redacts secret encodings and common credential forms", () => {
    const secret = "test secret+$value";
    const text = [
      secret,
      encodeURIComponent(secret),
      JSON.stringify(secret).slice(1, -1),
      "TOKEN=unknown-token-value",
      'API_KEY="$API_KEY"',
      "Authorization: Bearer another-token",
      "-----BEGIN RSA PRIVATE KEY-----\nprivate material\n-----END RSA PRIVATE KEY-----",
    ].join("\n");
    const redacted = redactValidationText(text, [secret]);
    expect(redacted).not.toContain(secret);
    expect(redacted).not.toContain("unknown-token-value");
    expect(redacted).not.toContain("$API_KEY");
    expect(redacted).not.toContain("another-token");
    expect(redacted).not.toContain("private material");
  });
});

describe("harness-captured visual proof reports", { timeout: 20_000 }, () => {
  it("never captures more visual proof bytes than the recording RPC accepts", async () => {
    const migrations = migrationSources()
      .map(({ sql }) => sql)
      .join("\n");
    const recorder = latestRoutine("internal.record_session_visual_proofs").statement;
    expect(recorder).toContain(`jsonb_array_length(p_visual_proofs) > ${MAX_VISUAL_PROOFS}`);
    expect(recorder).toContain(`total_bytes > ${MAX_VISUAL_PROOF_TOTAL_BYTES}`);
    expect(MAX_VISUAL_PROOF_TOTAL_BYTES).toBeLessThanOrEqual(
      MAX_VISUAL_PROOFS * MAX_VISUAL_PROOF_BYTES,
    );
    // Per-proof bounds: the sanitizer, the immutable table, the recorder, and
    // the Storage guard must all accept exactly what the capture admits.
    for (const fragment of [
      `session_visual_proof_assets_size_bytes_check CHECK (((size_bytes >= 1) AND (size_bytes <= ${MAX_VISUAL_PROOF_BYTES})))`,
      `session_visual_proof_assets_width_px_check CHECK (((width_px >= 1) AND (width_px <= ${MAX_VISUAL_PROOF_WIDTH})))`,
      `session_visual_proof_assets_height_px_check CHECK (((height_px >= 1) AND (height_px <= ${MAX_VISUAL_PROOF_HEIGHT})))`,
      `size_bytes::integer > ${MAX_VISUAL_PROOF_BYTES} then`,
      `(proof->>'sizeBytes')::numeric not between 1 and ${MAX_VISUAL_PROOF_BYTES}`,
      `(proof->>'widthPx')::numeric not between 1 and ${MAX_VISUAL_PROOF_WIDTH}`,
      `(proof->>'heightPx')::numeric not between 1 and ${MAX_VISUAL_PROOF_HEIGHT}`,
    ]) {
      expect(migrations).toContain(fragment);
    }
  });

  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC";
  const screenshotReport = {
    key: "desktop",
    path: "desktop.png",
    kind: "screenshot" as const,
    required: true,
  };

  it("sanitizes a full-page PNG into a separate visual proof collection", async () => {
    const script = `require('node:fs').writeFileSync(process.env.WALLIE_EVIDENCE_DIR + '/desktop.png', Buffer.from('${png}','base64'))`;
    const { sandbox, sha, plan } = await fixture([
      command("e2e", `node -e ${shellQuote(script)}`, [screenshotReport]),
    ]);
    const captured = await captureValidationEvidence({ sandbox, commitSha: sha, plan });
    expect(captured.records[0]).toMatchObject({
      key: "e2e",
      status: "passed",
      reportKeys: [],
      missingRequiredReports: [],
    });
    expect(captured.assets.filter((asset) => asset.kind !== "log")).toEqual([]);
    expect(captured.visualProofs).toHaveLength(1);
    expect(captured.visualProofs[0]).toMatchObject({
      key: "e2e/desktop",
      label: "desktop",
      required: true,
      width: 1,
      height: 1,
    });
    expect(captured.visualProofs[0]!.bytes.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
  });

  it("fails the command when a required screenshot exceeds the proof count cap", async () => {
    const reports = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...screenshotReport,
        key: `${prefix}-${index}`,
        path: `${prefix}-${index}.png`,
      }));
    const write = (prefix: string, count: number) =>
      `node -e ${shellQuote(
        `const fs=require('node:fs');for(let i=0;i<${count};i++)fs.writeFileSync(process.env.WALLIE_EVIDENCE_DIR+'/${prefix}-'+i+'.png',Buffer.from('${png}','base64'))`,
      )}`;
    const { sandbox, sha, plan } = await fixture([
      command("first", write("shot", MAX_VISUAL_PROOFS), reports("shot", MAX_VISUAL_PROOFS)),
      command("second", write("extra", 1), reports("extra", 1)),
    ]);
    const captured = await captureValidationEvidence({ sandbox, commitSha: sha, plan });
    expect(captured.visualProofs).toHaveLength(MAX_VISUAL_PROOFS);
    expect(captured.visualProofs.every((proof) => proof.commandKey === "first")).toBe(true);
    expect(captured.records[0]).toMatchObject({ status: "passed", missingRequiredReports: [] });
    expect(captured.records[1]).toMatchObject({
      status: "failed",
      reportKeys: [],
      missingRequiredReports: ["second/extra-0"],
    });
  });

  it("fails a required screenshot report that is not a PNG", async () => {
    const script = `require('node:fs').writeFileSync(process.env.WALLIE_EVIDENCE_DIR + '/desktop.png', 'not a png')`;
    const { sandbox, sha, plan } = await fixture([
      command("e2e", `node -e ${shellQuote(script)}`, [screenshotReport]),
    ]);
    const captured = await captureValidationEvidence({ sandbox, commitSha: sha, plan });
    expect(captured.visualProofs).toEqual([]);
    expect(captured.records[0]).toMatchObject({
      status: "failed",
      missingRequiredReports: ["e2e/desktop"],
    });
  });
});
