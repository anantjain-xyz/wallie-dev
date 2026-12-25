import fc from "fast-check";

import type { SessionListItem } from "@/features/sessions/types";
import { Constants } from "@/lib/supabase/database.types";

const PHASES = Constants.public.Enums.pipeline_phase_status;
const RUNS = Constants.public.Enums.agent_run_status;
/** Every phase with every state of the newest run, or no run. */
export const statusPairs = PHASES.flatMap((phaseStatus) =>
  [null, ...RUNS].map((latestRunStatus) => ({ latestRunStatus, phaseStatus })),
);

export const LISTED_AT = "2026-12-01T10:00:00.000Z";

export function listedSession(fields: Partial<SessionListItem> = {}): SessionListItem {
  return {
    archivedAt: null,
    createdAt: LISTED_AT,
    currentArtifactVersion: 1,
    currentStageId: "stage",
    currentStageName: "Build",
    currentStagePosition: 1,
    currentStageSlug: "build",
    id: "session",
    latestRunStatus: null,
    linearIssueId: null,
    linearIssueUrl: null,
    number: 7,
    phaseStatus: "awaiting_review",
    pipelineId: "pipeline",
    pullRequestCount: 0,
    pullRequests: [],
    rejectionCount: 0,
    repositoryFullName: null,
    title: "Session",
    updatedAt: LISTED_AT,
    workspaceId: "workspace",
    ...fields,
  };
}

const words = (wordLength: number, count: number) =>
  fc
    .array(fc.stringMatching(new RegExp(`^[A-Za-z0-9]{1,${wordLength}}$`)), {
      maxLength: count,
      minLength: 1,
    })
    .map((parts) => parts.join(" "));

/** Sessions with short and very long names, with and without links, metadata and an archive date. */
export const anyListedSession: fc.Arbitrary<SessionListItem> = fc
  .record({
    archived: fc.boolean(),
    linear: fc.boolean(),
    number: fc.integer({ max: 99_999, min: 1 }),
    pullRequests: fc.nat({ max: 2 }),
    repository: fc.option(
      fc
        .tuple(fc.stringMatching(/^[a-z-]{1,39}$/), fc.stringMatching(/^[a-z-]{1,60}$/))
        .map((names) => names.join("/")),
      { freq: 4, nil: null },
    ),
    stage: words(20, 3),
    status: fc.constantFrom(...statusPairs),
    title: words(40, 12),
  })
  .map((shape) =>
    listedSession({
      ...shape.status,
      archivedAt: shape.archived ? LISTED_AT : null,
      currentStageName: shape.stage,
      linearIssueId: shape.linear ? "OP-12" : null,
      linearIssueUrl: shape.linear ? "https://linear.app/acme/issue/OP-12" : null,
      number: shape.number,
      pullRequestCount: shape.pullRequests,
      pullRequests: Array.from({ length: shape.pullRequests }, (_, index) => ({
        branchName: `branch-${index}`,
        id: `pull-request-${index}`,
        isDraft: false,
        pullRequestNumber: 100 + index,
        pullRequestState: "open",
        pullRequestUrl: `https://github.com/acme/app/pull/${100 + index}`,
        repositoryFullName: shape.repository,
        repositoryHtmlUrl: "https://github.com/acme/app",
        updatedAt: LISTED_AT,
      })),
      repositoryFullName: shape.repository,
      title: shape.title,
    }),
  );
