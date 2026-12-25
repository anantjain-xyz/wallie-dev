import { createHash } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { BenchmarkComparisonError } from "./comparison";
import { readBenchmarkTrialPageEvidence } from "./trial-evidence";
import type { BenchmarkTrialEvidence } from "./trial-evidence-contracts";

const uuid = (value: number) => `83600000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const commit = "a".repeat(40);
const digest = "c".repeat(64);
const patch = "+approved change";

function evidence(runStatus: "running" | "success"): BenchmarkTrialEvidence {
  const noMedia = {
    availability: "unavailable" as const,
    owner: null,
    mediaPlanMatched: false,
    transcriptExpiredAt: null,
  };
  return {
    workspaceId: uuid(1),
    factoryId: uuid(2),
    experimentId: uuid(3),
    suite: { id: uuid(4), revisionId: uuid(5), revisionNumber: 1, name: "Fixture suite" },
    trial: {
      id: uuid(6),
      repetition: 1,
      seed: 0,
      timeoutMs: 60_000,
      eligibility: "eligible",
      eligibilityReason: null,
      status: runStatus === "running" ? "running" : "succeeded",
      reason: null,
      admitted: true,
      started: true,
    },
    task: {
      id: uuid(7),
      revisionId: uuid(8),
      revisionNumber: 1,
      name: "Fixture task",
      acceptanceCriteria: "Keep the exact fixture.",
      acceptanceTruncated: false,
      tags: [],
    },
    candidate: {
      key: digest,
      position: 1,
      definitionRevisionId: uuid(9),
      definitionDigest: digest,
      harness: "codex",
      model: "fixture",
      workerRuntime: "workerd",
      sandboxProvider: "vercel",
    },
    frozenInputs: {
      policyRevisionId: uuid(10),
      policyDigest: digest,
      checkoutSha: commit,
      inputSha: commit,
      sourceDefinitionRevisionId: null,
      sourceDefinitionDigest: null,
      contextManifestSha256: null,
    },
    source: noMedia,
    output: {
      ...noMedia,
      availability: "available",
      owner: {
        sessionId: uuid(13),
        runId: uuid(14),
        jobId: uuid(15),
        attemptCount: 1,
        runStatus,
        commitSha: commit,
        treeSha: commit,
      },
      inputCommitSha: commit,
      inputTreeSha: commit,
      resultDigest: digest,
      validation: null,
    },
    diff: {
      availability: "available",
      patch,
      sha256: createHash("sha256").update(patch).digest("hex"),
    },
    scores: [
      {
        scorerRevisionId: uuid(17),
        scorerId: uuid(18),
        name: "Fixture scorer",
        revisionNumber: 1,
        status: "pass",
        reason: null,
        score: { kind: "boolean", value: true },
        explanation: "The evidence supports the score.",
        evidenceAvailability: "available",
        evidenceLocations: [],
      },
    ],
  };
}

type Answer = { status: number; code?: string };

// What the database or its gateway answers when the events cannot be read right now.
const unavailable = fc.oneof(
  fc.constant<Answer>({ status: 0 }),
  fc.constantFrom(502, 503, 504).map((status): Answer => ({ status })),
  fc
    .constantFrom("57014", "57P01", "57P02", "57P03", "08000", "08006", "53100", "53300")
    .map((code): Answer => ({ status: 500, code })),
);
const denied = fc.constantFrom<Answer>(
  { status: 401, code: "PGRST301" },
  { status: 403, code: "42501" },
);

function reply({ status, code }: Answer) {
  if (status === 0) throw new TypeError("fetch failed");
  if (!code) return new Response("<html>Bad gateway</html>", { status });
  return Response.json({ code, message: "Refused.", details: null, hint: null }, { status });
}

describe("benchmark trial page invariants", () => {
  // Fix: ad11305b (#836)
  it("keeps the diff and scores when the transcript is unavailable or denied, and fails closed when the trial itself is", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          events: fc.oneof(
            {
              weight: 3,
              arbitrary: unavailable.map((answer) => ({ kind: "unavailable", answer })),
            },
            { weight: 1, arbitrary: denied.map((answer) => ({ kind: "denied", answer })) },
            { weight: 1, arbitrary: fc.constant({ kind: "read", answer: { status: 200 } }) },
          ),
          // The evidence read from which the trial is refused, or belongs to another suite.
          refused: fc.option(
            fc.record({ from: fc.nat({ max: 3 }), by: fc.constantFrom("access", "suite") }),
            { freq: 2, nil: undefined },
          ),
          settlesMidRead: fc.boolean(),
        }),
        async ({ events, refused, settlesMidRead }) => {
          let reads = 0;
          let refusal: number | undefined;
          const admin = createClient("https://factory.test", "fixture", {
            auth: { autoRefreshToken: false, persistSession: false },
            global: {
              fetch: async (input) => {
                const { pathname } = new URL(String(input));
                if (pathname === "/rest/v1/agent_run_events")
                  return events.kind === "read" ? Response.json([]) : reply(events.answer);
                if (pathname !== "/rest/v1/rpc/read_factory_benchmark_trial_evidence")
                  throw new Error(`Unexpected fixture request ${pathname}`);
                const read = reads++;
                const detail = evidence(settlesMidRead && read === 0 ? "running" : "success");
                if (refused && read >= refused.from) {
                  refusal = refused.by === "access" ? 403 : 404;
                  if (refused.by === "access") return reply({ status: 403, code: "42501" });
                  detail.suite.id = uuid(99);
                }
                return Response.json(detail);
              },
            },
          });
          const page = await readBenchmarkTrialPageEvidence(
            {
              admin,
              workspaceId: uuid(1),
              factoryId: uuid(2),
              experimentId: uuid(3),
              trialId: uuid(6),
              actorUserId: uuid(16),
            },
            uuid(4),
          ).catch((error: unknown) => {
            if (error instanceof BenchmarkComparisonError) return { failedWith: error.status };
            return { failedWith: `an unhandled error: ${JSON.stringify(error)}` };
          });

          if (refusal !== undefined) {
            expect(page).toEqual({ failedWith: refusal });
            return;
          }
          const { diff, scores, trial } = evidence("success");
          expect(page).toMatchObject({ detail: { diff, scores, trial } });
          if (!("transcript" in page)) throw new Error("The page has no transcript state.");
          if (events.kind === "denied") expect(page.transcript).toBeNull();
          else if (events.kind === "unavailable" || settlesMidRead)
            expect(page.transcript).toBe("retry");
          else expect(page.transcript).toMatchObject({ runId: uuid(14), entries: [] });
        },
      ),
      { numRuns: 200 },
    );
  });
});
