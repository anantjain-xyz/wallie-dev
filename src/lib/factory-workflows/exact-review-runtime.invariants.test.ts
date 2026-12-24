import { createHash } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type { PromptValue } from "@/lib/pipeline/prompt-safety";
import type { Database } from "@/lib/supabase/database.types";

const seen = vi.hoisted(() => ({
  crossings: [] as { value: unknown; text: string }[],
  sent: [] as { role: string; content: string }[][],
  diff: "",
}));
vi.mock("@/lib/pipeline/prompt-safety", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pipeline/prompt-safety")>();
  return {
    ...actual,
    // Records every crossing of the real boundary.
    verifyPromptBoundary: (value: PromptValue) => {
      const text = actual.verifyPromptBoundary(value);
      seen.crossings.push({ value, text });
      return text;
    },
  };
});
vi.mock("@/lib/factory-context/github-source", () => ({
  createGitHubResourceReader: async () => async (path: string) =>
    new TextEncoder().encode(
      JSON.stringify(
        path.startsWith("git/ref/")
          ? { ref: permit.retainedRef, object: { type: "commit", sha: permit.commitSha } }
          : { sha: permit.commitSha, tree: { sha: permit.treeSha } },
      ),
    ),
}));
vi.mock("@/lib/factory-evaluations/exact-diff", () => ({
  readFactoryJudgeCodeDiff: async () => ({ status: "available", text: seen.diff }),
}));
vi.mock("@/lib/validation-evidence/read-run-evidence", () => ({
  evaluateExactRunValidationEvidence: async () => [{ key: "tests", status: "passed" }],
}));
vi.mock("./foreman-openai", () => ({
  createOpenAiReadOnlyInference:
    () => async (request: { messages: { role: string; content: string }[] }) => {
      seen.sent.push(request.messages);
      return { status: "completed", output: '{"version":1,"verdict":"pass"}' };
    },
}));

import { drainExactFactoryWorkflowReview } from "./exact-review-runtime";

const id = (last: number) => `00000000-0000-4000-8000-${String(last).padStart(12, "0")}`;
const permit = {
  rootSessionId: id(1),
  workspaceId: id(2),
  factoryId: id(3),
  generation: 3,
  ownershipToken: id(4),
  parentSessionId: id(5),
  reviewId: id(6),
  reviewRunId: id(7),
  checkpointRunId: id(8),
  repositoryId: id(9),
  repositoryFullName: "fixture/source",
  retainedRef: `refs/wallie/checkpoints/${id(8)}/${"a".repeat(40)}`,
  commitSha: "a".repeat(40),
  treeSha: "b".repeat(40),
  requiredEvidence: ["tests"],
  reservedTokens: 6000,
  reservedCostUsd: 0.2,
  deadlineAt: "2099-01-01T00:00:00.000Z",
  created: true,
};
const inputSha = "c".repeat(40);

type Review = { ruleIds: string[]; promptMd: string; diff: string; prior: string | null };

function adminFor({ ruleIds, promptMd, prior }: Review) {
  const answers: Record<string, unknown> = {
    dispatch_next_factory_workflow_exact_review: { ...permit, ruleIds },
    read_factory_workflow_exact_review_provider: {
      model: "gpt-5.5",
      promptMd,
      promptSha256: createHash("sha256").update(promptMd, "utf8").digest("hex"),
      encryptedCredential: "synthetic-ciphertext",
      inputSha,
      comparisonBaseSha: inputSha,
      priorReview:
        prior === null
          ? null
          : {
              checkpointRunId: id(10),
              commitSha: inputSha,
              treeSha: permit.treeSha,
              findings: [{ ruleId: ruleIds[0], message: prior }],
            },
    },
    session_git_checkpoints: { input_sha: inputSha, output_sha: permit.commitSha },
    github_repositories: {
      repo_id: 82,
      full_name: permit.repositoryFullName,
      github_installation_id: id(11),
    },
    github_installations: { installation_id: 81 },
    is_factory_workflow_exact_review_active: true,
    record_factory_workflow_exact_review: id(12),
  };
  return createClient<Database>("http://localhost:9999", "test-key", {
    global: {
      fetch: async (input: string | Request | URL) => {
        const name = new URL(input instanceof Request ? input.url : input).pathname
          .split("/")
          .at(-1)!;
        if (!(name in answers)) throw new Error(`Unexpected request ${name}`);
        return Response.json(answers[name]);
      },
    },
  });
}

const text = fc.stringMatching(/^[A-Za-z0-9 .,<>"'{}_-]{0,40}$/);
const review: fc.Arbitrary<Review> = fc.record({
  ruleIds: fc.uniqueArray(fc.stringMatching(/^[a-z0-9]{1,8}(?:[.-][a-z0-9]{1,8}){0,2}$/), {
    minLength: 1,
    maxLength: 32,
  }),
  promptMd: text.map((value) => `Review for ${value}.`),
  diff: text,
  prior: fc.option(text.map((value) => `Fix ${value}.`)),
});

describe("exact review runtime invariants", () => {
  // Fix: 2f9e0d55 (#1172)
  it("builds each message only from classified values that crossed the prompt boundary, with trusted values alone in the system message", async () => {
    await fc.assert(
      fc.asyncProperty(review, async (input) => {
        seen.crossings = [];
        seen.sent = [];
        seen.diff = input.diff;
        await drainExactFactoryWorkflowReview(adminFor(input));

        const crossed = (trust: string) =>
          seen.crossings
            .filter(({ value }) => (value as PromptValue).trust === trust)
            .map((crossing) => crossing.text)
            .join("\n\n");
        expect(seen.sent).toEqual([
          [
            { role: "system", content: crossed("trusted") },
            { role: "user", content: crossed("untrusted") },
          ],
        ]);
        // The declared rules still reach the reviewer, as trusted text of their own.
        const rules = seen.crossings.filter(({ value }) =>
          (value as PromptValue).source.startsWith("workflow.reviewRuleIds"),
        );
        expect(rules.map((crossing) => crossing.text)).toEqual([
          `Declared rule IDs: ${JSON.stringify(input.ruleIds)}`,
        ]);
      }),
      { numRuns: 100 },
    );
  });
});
