import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";
import type { SessionPrMergeRequest } from "@/features/sessions/detail/pr-merge-status";
import { SessionCompletionSummary } from "@/features/sessions/detail/session-completion-summary";

import { MergeSettingFixture } from "./merge-setting-fixture";

const pullRequests = [
  { id: "pr-592", pullRequestNumber: 592, pullRequestUrl: "https://github.com/acme/app/pull/592" },
];
const base: SessionPrMergeRequest = {
  status: "pending",
  prNumber: 592,
  lastErrorCode: null,
  mergeCommitSha: null,
  attemptCount: 0,
  nextAttemptAt: "2026-12-01T12:00:00Z",
  deadlineAt: "2026-12-02T12:00:00Z",
  createdAt: "2026-12-01T12:00:00Z",
  settledAt: null,
};
const states: Array<{ label: string; request: SessionPrMergeRequest | null }> = [
  { label: "Pipeline opted out", request: null },
  { label: "Merging", request: base },
  {
    label: "Blocked by required checks",
    request: {
      ...base,
      status: "blocked",
      lastErrorCode: "required_checks_pending",
      attemptCount: 2,
    },
  },
  {
    label: "Merged",
    request: {
      ...base,
      status: "merged",
      mergeCommitSha: "9f2c4e1b7a0d3c5e8f1a2b4c6d8e0f1a3b5c7d9e",
      settledAt: "2026-12-01T12:01:00Z",
    },
  },
  {
    label: "Failed: workflow files",
    request: {
      ...base,
      status: "failed",
      lastErrorCode: "workflow_permission",
      settledAt: "2026-12-01T12:01:00Z",
    },
  },
  {
    label: "Not merged: head moved",
    request: {
      ...base,
      status: "superseded",
      lastErrorCode: "pr_head_changed",
      settledAt: "2026-12-01T12:01:00Z",
    },
  },
];

/** Merge on approval: the pipeline setting and the session result after final approval. */
export default function MergeOnApprovalPreview() {
  if (isProductionDeploy()) notFound();
  return (
    <main className="mx-auto max-w-[880px] space-y-8 px-4 py-8 sm:px-8" id="main-content">
      <section className="space-y-3">
        <h1 className="text-lg font-semibold text-foreground">Merge on approval</h1>
        <MergeSettingFixture />
      </section>
      {states.map(({ label, request }) => (
        <section className="space-y-2" key={label}>
          <h2 className="text-xs font-medium tracking-wide text-muted uppercase">{label}</h2>
          <SessionCompletionSummary
            mergeRequest={request}
            session={{ phaseStatus: "approved", pullRequests }}
          />
        </section>
      ))}
    </main>
  );
}
