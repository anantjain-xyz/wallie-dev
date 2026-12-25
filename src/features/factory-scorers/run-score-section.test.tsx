// @vitest-environment jsdom

import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { loadRunScores } from "@/lib/factory-evaluations/score-trends";
import type { RunScore } from "@/lib/factory-evaluations/score-trend-contracts";

import { RunScoreSection } from "./run-score-section";
import { RunEvaluationControls } from "./run-evaluation-governance";

vi.mock("@/lib/factory-evaluations/score-trends", () => ({ loadRunScores: vi.fn() }));
const mocks = vi.hoisted(() => ({ supabase: {} }));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  loadAuthenticatedWorkspaceContext: async () => ({
    workspace: { id: workspaceId },
    supabase: mocks.supabase,
  }),
}));

const workspaceId = "608a0000-0000-4000-8000-000000000001";
const factoryId = "608a0000-0000-4000-8000-000000000002";
const sessionId = "608a0000-0000-4000-8000-000000000003";
const runId = "608a0000-0000-4000-8000-000000000004";
const scorerId = "608a0000-0000-4000-8000-000000000005";
const revisionId = "608a0000-0000-4000-8000-000000000006";
const jobId = "608a0000-0000-4000-8000-000000000007";
const attemptId = "608a0000-0000-4000-8000-000000000008";
const reportId = "608a0000-0000-4000-8000-000000000009";
const sampleId = "608a0000-0000-4000-8000-000000000010";
const at = "2026-11-19T18:30:00Z";
const scoreRow = {
  evaluation_job_id: null,
  scorer_id: scorerId,
  scorer_revision_id: revisionId,
  scorer_revision_number: 2,
  scorer_name: "Release quality",
  scorer_slug: "release-quality",
  sample_outcome: "excluded",
  sample_reason: "missing_evidence",
  source_attempt_id: null,
  admission_paused: false,
  job_status: null,
  receipt: null,
  diff: null,
} satisfies RunScore;
const evaluated = {
  ...scoreRow,
  evaluation_job_id: jobId,
  job_status: "succeeded",
  sample_outcome: "sampled",
  sample_reason: null,
  receipt: {
    attempt_id: attemptId,
    workspace_id: workspaceId,
    factory_id: factoryId,
    job_id: jobId,
    session_id: sessionId,
    run_id: runId,
    scorer_revision_id: revisionId,
    sample_receipt_id: sampleId,
    target_commit_sha: "e".repeat(40),
    attempt_number: 1,
    attempt_outcome: "succeeded",
    profile_revision_id: null,
    provider_model: null,
    provider_name: null,
    provider_request_id: null,
    adapter_runtime: "openrouter-chat-v1",
    worker_runtime: null,
    evidence_digest: "c".repeat(64),
    status: "fail",
    reason: null,
    score: { kind: "boolean", value: false },
    result: {
      schemaVersion: 1,
      status: "fail",
      score: { kind: "boolean", value: false },
      evidence: [{ kind: "validation_report", id: reportId }],
    },
    explanation: "The report records two failed checks.",
    evidence_locations: [
      {
        reference: { kind: "validation_report", id: reportId },
        location: { kind: "lines", startLine: 1, endLine: 2 },
      },
    ],
    claimed_at: at,
    started_at: at,
    finished_at: at,
    latency_ms: 0,
    input_tokens: null,
    output_tokens: null,
    token_provenance: "unavailable",
    cost_usd: null,
    cost_provenance: "unavailable",
    estimation_revision: null,
    evidence_availability: "available",
  },
} satisfies RunScore;

describe("run score section", () => {
  it.each([
    [false, "No scorer evaluations recorded for this run."],
    [true, "Scorer evaluations are unavailable."],
  ] as const)(
    "preserves a compact deep link for evaluation results (unavailable: %s)",
    async (unavailable, message) => {
      const load = vi.mocked(loadRunScores);
      if (unavailable) load.mockRejectedValueOnce(new Error("No results"));
      else load.mockResolvedValueOnce({ factoryId, scores: [] });

      render(
        await RunScoreSection({
          workspaceSlug: "wallie",
          sessionId,
          sessionNumber: 2,
          runId,
          attempt: undefined,
        }),
      );
      expect(screen.getByText(message).id).toBe("scorer-evaluations");
      expect(screen.queryByRole("heading", { name: "Scorer evaluations" })).toBeNull();
    },
  );

  it("shows job cancellation while keeping an explicitly selected earlier failure", async () => {
    vi.mocked(loadRunScores).mockResolvedValue({
      factoryId,
      scores: [
        {
          ...evaluated,
          job_status: "canceled",
          receipt: {
            ...evaluated.receipt,
            attempt_outcome: "retryable_failure",
            status: "error",
            reason: "provider_unavailable",
            result: null,
            score: null,
            explanation: null,
            evidence_locations: null,
          },
        },
      ],
    });
    const scope = { workspaceSlug: "wallie", sessionId, sessionNumber: 2, runId };
    const view = render(await RunScoreSection({ ...scope, attempt: undefined }));
    expect(screen.getByText("Canceled", { exact: true })).toBeTruthy();
    expect(screen.queryByText("Evaluator error", { exact: true })).toBeNull();

    view.rerender(await RunScoreSection({ ...scope, attempt: attemptId }));
    expect(screen.getByText("Evaluator error", { exact: true })).toBeTruthy();
    expect(screen.getByText(/Judge provider unavailable/)).toBeTruthy();
  });

  it("links exact available evidence and distinguishes sample-only dispositions", async () => {
    vi.mocked(loadRunScores).mockResolvedValue({
      factoryId,
      scores: [
        evaluated,
        { ...scoreRow, scorer_revision_id: sampleId },
        {
          ...scoreRow,
          scorer_revision_id: reportId,
          sample_outcome: "not_sampled",
          sample_reason: null,
        },
      ],
    });
    render(
      await RunScoreSection({
        workspaceSlug: "wallie",
        sessionId,
        sessionNumber: 2,
        runId,
        attempt: attemptId,
      }),
    );
    expect(screen.getByRole("heading", { name: "Scorer evaluations" })).toBeTruthy();
    expect(screen.getByText("Missing evidence")).toBeTruthy();
    expect(screen.getByText("Not sampled")).toBeTruthy();
    const item = document.getElementById(`evaluation-${jobId}`);
    expect(item).toBeTruthy();
    const link = within(item ?? document.body).getByRole("link", {
      name: "Open validation report",
    });
    expect(link.getAttribute("href")).toBe(
      `/api/sessions/${sessionId}/validation-evidence/assets/${reportId}`,
    );
    expect(within(item ?? document.body).getByText("Lines 1–2")).toBeTruthy();
    expect(vi.mocked(loadRunScores)).toHaveBeenLastCalledWith(
      {},
      { workspaceId, sessionId, runId, evaluationAttempt: attemptId },
    );
  });

  it("opens the evidence's own attempt and the exact cited offset even when another scorer is selected", async () => {
    const otherAttempt = "608a0000-0000-4000-8000-000000000011";
    const browserEvidenceJob = "608a0000-0000-4000-8000-000000000012";
    const browserEvidenceRevision = "608a0000-0000-4000-8000-000000000013";
    const screenshotId = "608a0000-0000-4000-8000-000000000014";
    const recordingId = "608a0000-0000-4000-8000-000000000015";
    const locations: NonNullable<NonNullable<RunScore["receipt"]>["evidence_locations"]> = [
      { reference: { kind: "browser_screenshot", id: screenshotId }, location: { kind: "whole" } },
      {
        reference: { kind: "browser_recording", id: recordingId },
        location: { kind: "time", startMs: 750, endMs: 1000 },
      },
    ];
    vi.mocked(loadRunScores).mockResolvedValue({
      factoryId,
      scores: [
        evaluated,
        {
          ...evaluated,
          evaluation_job_id: browserEvidenceJob,
          scorer_revision_id: browserEvidenceRevision,
          receipt: {
            ...evaluated.receipt,
            attempt_id: otherAttempt,
            job_id: browserEvidenceJob,
            scorer_revision_id: browserEvidenceRevision,
            result: {
              ...evaluated.receipt.result,
              evidence: locations.map(({ reference }) => reference),
            },
            evidence_locations: locations,
          },
        },
      ],
    });
    render(
      await RunScoreSection({
        workspaceSlug: "wallie",
        sessionId,
        sessionNumber: 2,
        runId,
        attempt: attemptId,
      }),
    );
    const path = `/w/wallie/runs/${runId}?evaluationAttempt=${otherAttempt}`;
    expect(screen.getByRole("link", { name: "Open browser screenshot" }).getAttribute("href")).toBe(
      `${path}#browser-screenshot-${screenshotId}`,
    );
    expect(screen.getByRole("link", { name: "Open browser recording" }).getAttribute("href")).toBe(
      `${path}#browser-recording-citation-${recordingId}-750`,
    );
  });

  it("links cited artifacts, and says so when their links could not be loaded", async () => {
    const artifact = { kind: "artifact" as const, id: reportId };
    vi.mocked(loadRunScores).mockResolvedValue({
      factoryId,
      scores: [
        {
          ...evaluated,
          receipt: {
            ...evaluated.receipt,
            result: { ...evaluated.receipt.result, evidence: [artifact] },
            evidence_locations: [{ reference: artifact, location: { kind: "whole" } }],
          },
        },
      ],
    });
    const section = async (result: { data: unknown; error: unknown }) => {
      const query = { select: () => query, eq: () => query, in: async () => result };
      mocks.supabase = { from: () => query };
      return RunScoreSection({
        workspaceSlug: "wallie",
        sessionId,
        sessionNumber: 2,
        runId,
        attempt: undefined,
      });
    };
    const failure = "Artifact (link couldn’t be loaded)";
    try {
      const view = render(await section({ data: null, error: { code: "57014" } }));
      expect(screen.getByText(failure)).toBeTruthy();

      view.rerender(await section({ data: [], error: null }));
      expect(screen.getByText("Artifact", { exact: true })).toBeTruthy();
      expect(screen.queryByText(failure)).toBeNull();

      const row = { id: reportId, stage_slug: "plan", version: 3 };
      view.rerender(await section({ data: [row], error: null }));
      expect(screen.getByRole("link", { name: "Open artifact" }).getAttribute("href")).toContain(
        reportId,
      );
    } finally {
      mocks.supabase = {};
    }
  });

  it("keeps the verdict while withholding evidence and its explanation", async () => {
    vi.mocked(loadRunScores).mockResolvedValue({
      factoryId,
      scores: [
        {
          ...evaluated,
          receipt: {
            ...evaluated.receipt,
            evidence_availability: "withheld",
            evidence_digest: null,
            result: null,
            explanation: null,
            evidence_locations: null,
          },
        },
      ],
    });
    render(
      await RunScoreSection({
        workspaceSlug: "wallie",
        sessionId,
        sessionNumber: 2,
        runId,
        attempt: undefined,
      }),
    );
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByText("Evidence withheld")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open validation report" })).toBeNull();
    expect(screen.queryByText(evaluated.receipt.explanation)).toBeNull();
  });
});

it("pages exact re-evaluations while retaining other history filters", () => {
  const older = "2026-11-19T01:02:03.123456+00:00";
  render(
    <RunEvaluationControls
      workspaceSlug="wallie"
      scope={{ workspaceId, factoryId }}
      receipt={evaluated.receipt}
      visibleJobIds={new Set()}
      data={{
        review: null,
        rubric: { scorerId, revisionId, revisionNumber: 2 },
        canManage: false,
        paused: false,
        targets: [],
        nextTarget: null,
        page: {
          beforeReevaluationJob: jobId,
          beforeReevaluationAt: at,
          beforeAdjudicationId: reportId,
          beforeAdjudicationAt: at,
        },
        reevaluations: {
          jobs: [
            {
              job_id: sampleId,
              prior_attempt_id: attemptId,
              target_scorer_revision_id: revisionId,
              status: "queued",
              receipt: null,
            },
          ],
          next_before_created_at: older,
          next_before_job_id: sampleId,
        },
      }}
    />,
  );
  const url = (name: string) =>
    new URL(screen.getByRole("link", { name }).getAttribute("href") ?? "", "https://wallie.test");
  const next = url("Older re-evaluations");
  expect(screen.queryByRole("link", { name: "Open re-evaluation" })).toBeNull();
  expect(next.searchParams.get("evaluationAttempt")).toBe(attemptId);
  expect(next.searchParams.get("beforeReevaluationAt")).toBe(older);
  expect(next.searchParams.get("beforeReevaluationJob")).toBe(sampleId);
  expect(next.searchParams.get("beforeAdjudicationId")).toBe(reportId);
  const latest = url("Latest re-evaluations");
  expect(latest.searchParams.has("beforeReevaluationJob")).toBe(false);
  expect(latest.searchParams.get("beforeAdjudicationId")).toBe(reportId);
});

it("opens an exact saved adjudication outside the ordinary history page and keeps it across pages", () => {
  const selected = {
    id: reportId,
    attempt_id: attemptId,
    disposition: "disputed" as const,
    expected_status: "pass" as const,
    note: "Saved case outside this page",
    created_at: at,
  };
  render(
    <RunEvaluationControls
      workspaceSlug="wallie"
      scope={{ workspaceId, factoryId }}
      receipt={evaluated.receipt}
      visibleJobIds={new Set()}
      data={{
        rubric: { scorerId, revisionId, revisionNumber: 2 },
        canManage: false,
        paused: false,
        targets: [],
        nextTarget: null,
        reevaluations: null,
        page: { evaluationAdjudication: selected.id },
        review: {
          can_adjudicate: false,
          selected_adjudication: selected,
          adjudications: [{ ...selected, id: sampleId, note: "Recent review" }],
          has_more: true,
          next_before_adjudication_id: sampleId,
          next_before_created_at: at,
        },
      }}
    />,
  );
  expect(screen.getByRole("heading", { name: "Saved adjudication" })).toBeTruthy();
  const selectedCard = document.getElementById(`adjudication-${selected.id}`) ?? document.body;
  expect(within(selectedCard).getByText(selected.note)).toBeTruthy();
  expect(
    within(selectedCard)
      .getByRole("link", { name: "Pinned rubric · Revision 2" })
      .getAttribute("href"),
  ).toContain(`revision=${revisionId}`);
  const url = new URL(
    screen.getByRole("link", { name: "Older adjudications" }).getAttribute("href") ?? "",
    "https://wallie.test",
  );
  expect(url.searchParams.get("evaluationAttempt")).toBe(attemptId);
  expect(url.searchParams.get("evaluationAdjudication")).toBe(selected.id);
  expect(url.searchParams.get("beforeAdjudicationId")).toBe(sampleId);
});
