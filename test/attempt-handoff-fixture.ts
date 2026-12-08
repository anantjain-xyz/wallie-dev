import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";

import {
  AttemptHandoffError,
  createAttemptTimings,
  handoffSignal,
  reserveAttemptHandoff,
  VALIDATION_COMMAND_TAIL_MS,
} from "@/lib/pipeline/attempt-handoff";
import { publishSessionCheckpoint } from "@/lib/pipeline/checkpoint-publication";
import { captureSourceCheckpoint } from "@/lib/pipeline/source-checkpoint";
import { prepareSourceDelivery } from "@/lib/pipeline/source-delivery";
import type { SandboxHandle } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";
import type { ValidationPlan } from "@/lib/validation-evidence/contracts";
import { validateCheckpoint } from "@/lib/validation-evidence/service";

vi.mock("@/lib/workspaces/resource-operations", () => ({
  uploadWorkspaceObject: async (_: unknown, input: { bucket: string }) => ({
    error: input.bucket === "session-source-checkpoints" ? new Error("use private fallback") : null,
  }),
}));
vi.mock("@/features/github/sandbox-token", () => ({
  mintSandboxRepositoryToken: async () => "fixture-only",
}));
vi.mock("@/lib/pipeline/source-delivery-sandbox", () => ({
  restoreAndPushSourceInSandbox: async (input: {
    retainedRef: string;
    beforePush: () => Promise<void>;
  }) => {
    await input.beforePush();
    return input.retainedRef;
  },
}));

const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);
const treeSha = "c".repeat(40);
const runId = "fixture-run";
const jobId = "fixture-job";
const workspaceId = "fixture-workspace";
const attemptCount = 2;
const retainedRef = `refs/wallie/checkpoints/${runId}/${headSha}`;
const title = "Exact fixture";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function fixture(
  options: {
    timeoutSeconds?: number | number[];
    blockSecond?: boolean;
    failSecond?: boolean;
    truncateSecond?: boolean;
    emptyPlan?: boolean;
    unchanged?: boolean;
    requireEvidenceOnUnchanged?: boolean;
  } = {},
) {
  const plan: ValidationPlan = {
    version: 1,
    commands: (options.emptyPlan ? [] : ["lint", "types", "unit", "smoke"]).map((key, index) => ({
      key,
      command: "fixture check",
      timeoutSeconds:
        (Array.isArray(options.timeoutSeconds)
          ? options.timeoutSeconds[index]
          : options.timeoutSeconds) ?? 45,
      reports: [],
    })),
  };
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  const launches: number[] = [];
  const cutoffs: number[] = [];
  const killed = vi.fn().mockResolvedValue(undefined);
  const finishSecond = deferred<string>();
  const enteredSecond = deferred<void>();
  const bundle = Buffer.from("# v2 git bundle\nfixture source");
  const commitSha = options.unchanged ? baseSha : headSha;
  const checkpointOutput = options.unchanged
    ? `UNCHANGED\n${commitSha}`
    : `BUNDLE\n${commitSha}\n${bundle.length}\n${bundle.toString("base64")}`;
  const commandOutput = {
    exitCode: 0,
    error: false,
    timedOut: false,
    truncated: false,
    log: "b2sK",
    reports: [],
  };
  const writeFile = vi.fn().mockResolvedValue(undefined);
  const sandbox = {
    id: "fixture-sandbox",
    repoPath: "/fixture",
    writeFile,
    exec: vi.fn(async (cmd: string, args: string[]) => {
      let stdout: string | Promise<string>;
      if (cmd === "bash") stdout = checkpointOutput;
      else if (args[2]?.startsWith("/tmp/wallie-validation-plan-")) stdout = JSON.stringify(plan);
      else if (args[2]?.startsWith("{")) {
        launches.push(Date.now());
        cutoffs.push(Number(args[4]));
        if (launches.length === 2 && options.blockSecond) {
          stdout = finishSecond.promise;
          enteredSecond.resolve();
        } else {
          const truncated = Boolean(options.truncateSecond && launches.length === 2);
          stdout = JSON.stringify({
            ...commandOutput,
            exitCode: options.failSecond && launches.length === 2 ? 7 : 0,
            truncated,
            log: truncated ? "" : commandOutput.log,
          });
        }
      } else stdout = JSON.stringify({ commitSha, treeSha, clean: true });
      return {
        output: async () => ({ stdout: await stdout, stderr: "" }),
        exitCode: Promise.resolve(0),
        kill: killed,
      };
    }),
  } as unknown as SandboxHandle;
  let source: Record<string, unknown> | undefined;
  let deadlineAt: string | undefined;
  let adopted = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname.split("/").at(-1)!;
    const body =
      request.method === "POST" ? ((await request.json()) as Record<string, unknown>) : {};
    requests.push({ path, body });
    if (path === "pin_session_validation_plan")
      return Response.json({
        run_id: runId,
        commit_sha: commitSha,
        validation_tree_sha: treeSha,
        plan,
      });
    if (path === "record_session_validation_evidence_with_visual_proofs")
      return Response.json(null);
    if (path === "record_session_attempt_timing") return Response.json(true);
    if (path === "prepare_session_source_and_checkpoint_publication") {
      source = {
        base_sha: body.p_base_sha,
        head_sha: body.p_head_sha,
        bundle_base64: body.p_bundle_base64,
        repository_id: "repo",
        workspace_id: workspaceId,
        repository_full_name: "example/repo",
        run_id: runId,
        job_id: jobId,
        session_id: "session",
        attempt_count: attemptCount,
      };
      deadlineAt = body.p_deadline_at as string;
      return Response.json(true);
    }
    if (path === "prepare_session_checkpoint_publication")
      return Response.json(body.p_deadline_at === deadlineAt);
    if (path === "claim_session_checkpoint_publication") return Response.json("claim");
    if (path === "session_checkpoint_publications") {
      const row = {
        run_id: runId,
        workspace_id: workspaceId,
        job_id: jobId,
        session_id: "session",
        attempt_count: attemptCount,
        deadline_at: deadlineAt,
        retained_ref: retainedRef,
        claim_id: "claim",
        status: adopted ? "adopted" : "claimed",
      };
      return Response.json(new URL(request.url).searchParams.has("claim_id") ? row : [row]);
    }
    if (path === "assert_session_checkpoint_publication_claim") return Response.json(true);
    if (path === "session_source_deliveries") return Response.json(source);
    if (path === "github_repositories")
      return Response.json([
        { repo_id: 12, full_name: "example/repo", github_installation_id: "install" },
      ]);
    if (path === "github_installations") return Response.json([{ installation_id: 42 }]);
    if (new URL(request.url).pathname === "/repos/example/repo")
      return Response.json({ id: 12, full_name: "example/repo" });
    if (path === "adopt_session_checkpoint_publication") {
      adopted =
        body.p_run_id === runId &&
        body.p_claim_id === "claim" &&
        body.p_remote_ref === retainedRef &&
        body.p_remote_sha === headSha &&
        Date.now() < Date.parse(deadlineAt!);
      return Response.json(adopted);
    }
    throw new Error(`Unexpected fixture RPC: ${path}`);
  });
  const admin = createClient<Database>("https://fixture.supabase.test", "fixture-only", {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const now = Date.now();
  const hard = now + 30 * 60_000;
  const phases = reserveAttemptHandoff(hard, true, now);
  const timings = createAttemptTimings(admin, { runId, jobId, attemptCount });
  const validate = async (signal: AbortSignal, beginFinalization: () => Promise<void>) => {
    const checkpoint = await captureSourceCheckpoint({ sandbox, baseSha, signal });
    return validateCheckpoint({
      admin,
      sandbox,
      checkpoint,
      workspaceId,
      pipelineId: "pipeline",
      runId,
      secrets: [],
      handoff: {
        signal,
        deadlineMs: phases.validationDeadlineMs,
        finalizationDeadlineMs: hard,
        timings,
        beginFinalization,
        profile: { requiredEvidence: ["lint", "types", "unit", "smoke"] },
        requireEvidenceOnUnchanged: options.requireEvidenceOnUnchanged ?? false,
      },
    });
  };
  return {
    admin,
    now,
    hard,
    phases,
    requests,
    launches,
    cutoffs,
    killed,
    writeFile,
    finishSecond,
    enteredSecond,
    validate,
  };
}

export function testAttemptHandoff() {
  it.each([
    { unchanged: true, requireEvidenceOnUnchanged: false, permitted: true },
    { unchanged: false, requireEvidenceOnUnchanged: false, permitted: false },
    { unchanged: true, requireEvidenceOnUnchanged: true, permitted: false },
  ])(
    "allows an empty plan only for unchanged source outside a review repair ($unchanged, $requireEvidenceOnUnchanged)",
    async ({ permitted, ...options }) => {
      try {
        const f = fixture({ ...options, emptyPlan: true });
        const begin = vi.fn().mockResolvedValue(undefined);
        const operation = f.validate(new AbortController().signal, begin);
        if (permitted) {
          await expect(operation).resolves.toEqual({
            kind: "unchanged",
            baseSha,
            headSha: baseSha,
          });
          expect(begin).toHaveBeenCalledTimes(1);
        } else {
          await expect(operation).rejects.toMatchObject({ code: "validation_incomplete" });
          expect(begin).not.toHaveBeenCalled();
        }
        expect(f.launches).toEqual([]);
        expect(f.requests.map(({ path }) => path)).toEqual(["pin_session_validation_plan"]);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("adopts the exact validated commit after a late multi-check handoff", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      await vi.advanceTimersByTimeAsync(19 * 60_000 + 59_000);
      using checks = handoffSignal(
        f.phases.validationDeadlineMs,
        undefined,
        new AttemptHandoffError("validation_timeout"),
      );
      const result = await f.validate(checks.signal, async () => {
        checks.check();
        checks[Symbol.dispose]();
        await vi.advanceTimersByTimeAsync(f.phases.validationDeadlineMs - Date.now() + 1);
      });
      expect(Date.now()).toBeGreaterThan(f.phases.validationDeadlineMs);
      expect(Date.now()).toBeLessThan(f.hard);
      expect(result).toMatchObject({ baseSha, headSha });
      const deadlineAt = new Date(f.hard).toISOString();
      const publication = { artifactMarkdown: title, deadlineAt, expectedArtifactVersion: 0 };
      expect(
        await prepareSourceDelivery({
          admin: f.admin,
          baseBranch: "main",
          body: title,
          title,
          checkpoint: result,
          repositoryId: "repo",
          runId,
          workspaceId,
          publication,
          onDurable: () => undefined,
        }),
      ).toBe(true);
      expect(
        await publishSessionCheckpoint({
          admin: f.admin,
          runId,
          jobId,
          workspaceId,
          attemptCount,
          ...publication,
        }),
      ).toBe("adopted");
      expect(f.launches).toHaveLength(4);
      expect(f.requests).toContainEqual({
        path: "record_session_validation_evidence_with_visual_proofs",
        body: expect.objectContaining({
          p_run_id: runId,
          p_commit_sha: headSha,
          p_validation_tree_sha: treeSha,
          p_records: Array.from({ length: 4 }, () =>
            expect.objectContaining({ status: "passed", commitSha: headSha, treeSha }),
          ),
        }),
      });
      expect(f.requests.some(({ path }) => path.includes("pull_request"))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("runs a plan whose declared timeouts exceed the runway when its checks finish in time", async () => {
    vi.useFakeTimers();
    try {
      // Production shape: 300/300/300/120-second caps with 976,276 ms of
      // validation window left. The caps sum to more than the window.
      const f = fixture({ timeoutSeconds: [300, 300, 300, 120] });
      const availableMs = 976_276;
      await vi.advanceTimersByTimeAsync(f.phases.validationDeadlineMs - f.now - availableMs);
      expect((300 + 300 + 300 + 120) * 1000).toBeGreaterThan(availableMs);
      const finalization = vi.fn().mockResolvedValue(undefined);
      const result = await f.validate(new AbortController().signal, finalization);
      expect(result).toMatchObject({ baseSha, headSha });
      expect(finalization).toHaveBeenCalledWith("completed");
      expect(f.launches).toHaveLength(4);
      // Every command may run to the same cutoff, short of the finalization reserve.
      expect(new Set(f.cutoffs)).toEqual(
        new Set([f.phases.validationDeadlineMs - VALIDATION_COMMAND_TAIL_MS]),
      );
      const pinned = f.requests.find(({ path }) => path === "pin_session_validation_plan")!;
      expect(
        (pinned.body.p_plan as ValidationPlan).commands.map(({ timeoutSeconds }) => timeoutSeconds),
      ).toEqual([300, 300, 300, 120]);
      expect(f.requests).toContainEqual({
        path: "record_session_validation_evidence_with_visual_proofs",
        body: expect.objectContaining({
          p_commit_sha: headSha,
          p_validation_tree_sha: treeSha,
          p_records: Array.from({ length: 4 }, () => expect.objectContaining({ status: "passed" })),
        }),
      });
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("ends the attempt when the runway stops a check before its declared timeout", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture({ timeoutSeconds: 300, blockSecond: true });
      // Four minutes of window remain: less than one 300-second cap.
      await vi.advanceTimersByTimeAsync(f.phases.validationDeadlineMs - f.now - 240_000);
      const finalization = vi.fn().mockResolvedValue(undefined);
      const operation = f.validate(new AbortController().signal, finalization);
      const outcome = expect(operation).rejects.toMatchObject({
        code: "insufficient_runway",
        message: expect.stringContaining("could not finish before the finalization reserve"),
      });
      await f.enteredSecond.promise;
      const cutoff = f.phases.validationDeadlineMs - VALIDATION_COMMAND_TAIL_MS;
      expect(f.cutoffs).toEqual([cutoff, cutoff]);
      await vi.advanceTimersByTimeAsync(cutoff - Date.now());
      f.finishSecond.resolve(
        JSON.stringify({
          exitCode: null,
          error: true,
          timedOut: true,
          clipped: true,
          truncated: true,
          log: "",
          reports: [],
        }),
      );
      await outcome;
      expect(Date.now()).toBeLessThan(f.phases.validationDeadlineMs);
      expect(f.launches).toHaveLength(2);
      expect(finalization).not.toHaveBeenCalled();
      expect(f.requests).toContainEqual({
        path: "record_session_attempt_timing",
        body: expect.objectContaining({
          p_phase: "command",
          p_ordinal: 2,
          p_outcome: "insufficient_runway",
        }),
      });
      expect(f.requests.some(({ path }) => /evidence|publication/.test(path))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("does not launch a check once only the harness tail of the validation window remains", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      await vi.advanceTimersByTimeAsync(
        f.phases.validationDeadlineMs - f.now - VALIDATION_COMMAND_TAIL_MS,
      );
      await expect(
        f.validate(new AbortController().signal, async () => undefined),
      ).rejects.toMatchObject({ code: "insufficient_runway" });
      expect(f.launches).toEqual([]);
      expect(f.requests.map(({ path, body }) => [path, body.p_outcome])).toEqual([
        ["pin_session_validation_plan", undefined],
        ["record_session_attempt_timing", undefined],
        ["record_session_attempt_timing", "insufficient_runway"],
      ]);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("completes validation when a passing check exceeds the 64 KiB log cap and omits the truncated log", async () => {
    try {
      const f = fixture({ truncateSecond: true });
      const finalization = vi.fn().mockResolvedValue(undefined);
      const checkpoint = await f.validate(new AbortController().signal, finalization);
      expect(checkpoint.headSha).toBe(headSha);
      expect(finalization).toHaveBeenCalledWith("completed");
      const evidence = f.requests.find(
        ({ path }) => path === "record_session_validation_evidence_with_visual_proofs",
      );
      expect(evidence?.body).toMatchObject({
        p_commit_sha: headSha,
        p_validation_tree_sha: treeSha,
        p_records: expect.arrayContaining([
          expect.objectContaining({ key: "types", status: "passed", exitCode: 0 }),
        ]),
      });
      const assets = (evidence?.body.p_assets ?? []) as Array<{ key: string }>;
      expect(assets.map(({ key }) => key)).toEqual(["lint/log", "unit/log", "smoke/log"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    { truncateSecond: false, expectedAssets: ["lint/log", "types/log", "unit/log", "smoke/log"] },
    { truncateSecond: true, expectedAssets: ["lint/log", "unit/log", "smoke/log"] },
  ])(
    "retains a completed failing check on the exact source without preparing publication (truncated=$truncateSecond)",
    async ({ truncateSecond, expectedAssets }) => {
      try {
        const f = fixture({ failSecond: true, truncateSecond });
        const finalization = vi.fn().mockResolvedValue(undefined);
        await expect(f.validate(new AbortController().signal, finalization)).rejects.toMatchObject({
          code: "validation_failed",
        });
        expect(finalization).toHaveBeenCalledWith("failed");
        const evidence = f.requests.find(
          ({ path }) => path === "record_session_validation_evidence_with_visual_proofs",
        );
        expect(evidence?.body).toMatchObject({
          p_commit_sha: headSha,
          p_validation_tree_sha: treeSha,
          p_records: expect.arrayContaining([
            expect.objectContaining({ key: "types", status: "failed", exitCode: 7 }),
          ]),
        });
        const assets = (evidence?.body.p_assets ?? []) as Array<{ key: string }>;
        expect(assets.map(({ key }) => key)).toEqual(expectedAssets);
        expect(f.requests.some(({ path }) => path.includes("publication"))).toBe(false);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("persists partial timings when a provider ignores abort without persisting any passing evidence", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture({ blockSecond: true });
      const signal = new AbortController();
      const operation = f.validate(signal.signal, async () => undefined);
      const outcome = expect(operation).rejects.toMatchObject({ code: "validation_timeout" });
      await f.enteredSecond.promise;
      await vi.advanceTimersByTimeAsync(60_000);
      await outcome;
      f.finishSecond.resolve("too late");
      await vi.advanceTimersByTimeAsync(0);
      expect(f.writeFile).toHaveBeenCalledWith(
        expect.stringMatching(/^\/tmp\/wallie-validation-cancel-/),
        "",
        { mode: 0o600 },
      );
      expect(f.killed).not.toHaveBeenCalled();
      const timings = f.requests
        .filter(({ path }) => path === "record_session_attempt_timing")
        .map(({ body }) => body);
      expect(timings).toEqual([
        expect.objectContaining({ p_phase: "command", p_ordinal: 1, p_budget_ms: 45_000 }),
        expect.objectContaining({ p_phase: "command", p_ordinal: 1, p_outcome: "completed" }),
        expect.objectContaining({ p_phase: "command", p_ordinal: 2, p_budget_ms: 45_000 }),
        expect.objectContaining({ p_phase: "command", p_ordinal: 2, p_outcome: "timeout" }),
      ]);
      expect(f.requests.some(({ path }) => /evidence|publication/.test(path))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
}
