import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadRequiredWorkspaceSandboxConnection } from "@/lib/sandbox-connections/server";
import type { Database, Tables } from "@/lib/supabase/database.types";

import type { QualifiedTrialClaim } from "./qualified-trial-contracts";
import { runBenchmarkTrial } from "./qualified-trial";
import { withQualifiedBenchmarkReplay } from "./replay-sandbox";

vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: vi.fn(),
}));
vi.mock("./replay-sandbox", () => ({ withQualifiedBenchmarkReplay: vi.fn() }));

const id = (number: number) => `73600000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const upstreamModel = "gpt-4.1-2025-04-14";

function claim(harness: "codex" | "opencode") {
  return {
    runnerRevision: "openai-responses-v1",
    identity: {
      trialId: id(1),
      jobId: id(2),
      runId: id(3),
      workspaceId: id(4),
      factoryId: id(5),
      sessionId: id(6),
      actorUserId: id(7),
      attemptCount: 1,
    },
    deadlineAt: new Date(Date.now() + 60_000).toISOString(),
    taskRevisionId: id(8),
    policyRevisionId: id(9),
    policyDigest: "a".repeat(64),
    workerRuntime: "workerd",
    sandboxConnectionRevision: id(10),
    inferenceConnectionRevision: id(11),
    candidate: {
      definitionRevisionId: id(12),
      definitionDigest: "b".repeat(64),
      effectiveExecutionDigest: "c".repeat(64),
      qualificationId: id(13),
      harness,
      upstreamModel,
      nativeModel: harness === "codex" ? upstreamModel : `openai/${upstreamModel}`,
      toolchain: {
        image: `vcr.vercel.com/vercel/sandbox/universal@sha256:${"d".repeat(64)}`,
        cliVersion: "1.2.3",
        cliDigest: "e".repeat(64),
      },
    },
  } satisfies QualifiedTrialClaim;
}

function admin(runnerRevision: string, trial: unknown) {
  const calls: string[] = [];
  const client = createClient<Database>("https://db.example.test", "test-736", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (url) => {
        const name = new URL(String(url)).pathname.split("/").at(-1) ?? "";
        calls.push(name);
        if (name === "factory_benchmark_trials")
          return Response.json({ runner_revision: runnerRevision });
        if (name === "start_factory_benchmark_live_trial") return Response.json(trial);
        if (name === "fail_factory_benchmark_trial") return Response.json(true);
        throw new Error(`Unexpected test request ${name}`);
      },
    },
  });
  return { client, calls };
}

const job = {
  id: id(2),
  session_id: id(6),
  workspace_id: id(4),
  attempt_count: 1,
} as Tables<"agent_jobs">;

describe("qualified trial relay selection", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://wallie.test/ignored/path");
    vi.mocked(loadRequiredWorkspaceSandboxConnection).mockResolvedValue({
      provider: "vercel",
      connection: {
        provider: "vercel",
        revision: id(10),
        credentials: { projectId: "test-project", teamId: "test-team", token: "test-token" },
      },
    });
    vi.mocked(withQualifiedBenchmarkReplay).mockRejectedValue(new Error("stop after profile"));
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(["codex", "opencode"] as const)(
    "dispatches the qualified runner and pins the %s relay URL",
    async (harness) => {
      const { client, calls } = admin("openai-responses-v1", claim(harness));
      await expect(
        runBenchmarkTrial({ admin: client, job, workerRuntime: "workerd" }),
      ).resolves.toMatchObject({ result: "error" });
      expect(calls).toEqual([
        "factory_benchmark_trials",
        "start_factory_benchmark_live_trial",
        "fail_factory_benchmark_trial",
      ]);
      const [input] = vi.mocked(withQualifiedBenchmarkReplay).mock.calls[0]!;
      expect(input.profile).toEqual({
        image: `vcr.vercel.com/vercel/sandbox/universal@sha256:${"d".repeat(64)}`,
        proxyUrl: "https://wallie.test/api/internal/benchmark-openai",
        inferenceHost: "api.openai.com",
      });
      expect(input.candidate).toEqual({
        harness,
        model: harness === "codex" ? upstreamModel : `openai/${upstreamModel}`,
        definitionDigest: "b".repeat(64),
      });
    },
  );

  it("rejects an unknown captured runner", async () => {
    const { client } = admin("anthropic-messages-v1", null);
    await expect(
      runBenchmarkTrial({ admin: client, job, workerRuntime: "workerd" }),
    ).rejects.toThrow(new Error("The captured benchmark runner is unsupported."));
  });

  it("rejects an OpenCode claim whose native model is not the provider key", async () => {
    const trial = claim("opencode");
    trial.candidate.nativeModel = `opencode/${upstreamModel}`;
    const { client } = admin("openai-responses-v1", trial);
    await expect(
      runBenchmarkTrial({ admin: client, job, workerRuntime: "workerd" }),
    ).rejects.toThrow(new Error("The live benchmark start returned an invalid claim."));
  });
});
