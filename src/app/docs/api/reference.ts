import "server-only";

import { factoryReadRoutes } from "@/lib/factory-read-api/contracts";
import { factoryReadOpenApi } from "@/lib/factory-read-api/openapi";
import { factoryMutationRoutes } from "@/lib/factory-session-mutations/contracts";

export const factoryApiPrefix = "/api/v1/workspaces/{workspaceId}/factories/{factoryId}";

export const exampleIds = {
  workspace: "11111111-1111-4111-8111-111111111111",
  factory: "22222222-2222-4222-8222-222222222222",
  session: "33333333-3333-4333-8333-333333333333",
  stage: "44444444-4444-4444-8444-444444444444",
  artifact: "55555555-5555-4555-8555-555555555555",
  run: "66666666-6666-4666-8666-666666666666",
  nextRun: "77777777-7777-4777-8777-777777777777",
  job: "88888888-8888-4888-8888-888888888888",
  receipt: "99999999-9999-4999-8999-999999999999",
  clarification: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  agent: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  repository: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  feedback: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
};

type Field = readonly [name: string, location: "Path" | "Query" | "JSON", description: string];
type OperationDetails = {
  title: string;
  description: string;
  fields: readonly Field[];
  query?: Record<string, string>;
  body?: Record<string, unknown>;
  status: 200 | 201;
  response: object;
};

type SpecOperation = { operationId: string; "x-wallie-scope"?: string };
type SpecPath = { get?: SpecOperation; post?: SpecOperation };
const specPaths: Partial<Record<string, SpecPath>> = factoryReadOpenApi.paths;

function operation(method: "get" | "post", path: string, details: OperationDetails) {
  const spec = specPaths[path]?.[method];
  const scope = spec?.["x-wallie-scope"] ?? (method === "get" ? "sessions:read" : undefined);
  if (!spec?.operationId || !scope || !path.startsWith(`${factoryApiPrefix}/`)) {
    throw new Error(`Missing Factory API reference contract: ${method} ${path}`);
  }

  return {
    ...details,
    id: spec.operationId,
    method: method === "get" ? ("GET" as const) : ("POST" as const),
    path,
    suffix: path.slice(factoryApiPrefix.length),
    scope,
  };
}

const pageFields = [
  ["cursor", "Query", "Optional opaque nextCursor from the previous page."],
  ["limit", "Query", "Optional maximum results per page. Integer from 1 to 50; default 25."],
] as const satisfies readonly Field[];
const sessionField = [
  "sessionId",
  "Path",
  "Required session UUID, not the display number.",
] as const;
const exactReviewFields = [
  ["artifactId", "JSON", "Required artifact UUID from the current review."],
  [
    "artifactVersion",
    "JSON",
    "Required artifact version from the current review. Positive integer.",
  ],
  [
    "reviewRevision",
    "JSON",
    "Required review revision from the current review. Non-negative integer.",
  ],
] as const satisfies readonly Field[];

const canonicalUrl = "/w/example-workspace/sessions/42";
const artifactQuery = `artifactStage=plan&artifactId=${exampleIds.artifact}&artifactVersion=2`;
const createdAt = "2026-01-01T12:00:00Z";
const finishedAt = "2026-01-01T12:04:00Z";

const exactReview = {
  artifactId: exampleIds.artifact,
  artifactVersion: 2,
  reviewRevision: 3,
};

const sessionExample = {
  id: exampleIds.session,
  number: 42,
  title: "Add a health check",
  status: "awaiting_review",
  archivedAt: null,
  createdAt,
  updatedAt: finishedAt,
  currentStageId: exampleIds.stage,
  currentRunId: exampleIds.run,
  specificationStageId: null,
  canonicalUrl,
  review: {
    ...exactReview,
    stageId: exampleIds.stage,
    stageSlug: "plan",
    runId: exampleIds.run,
    attemptCount: 1,
    checkpointRunId: exampleIds.run,
    clarification: null,
    href: `${canonicalUrl}?${artifactQuery}&reviewStageId=${exampleIds.stage}&reviewRevision=3`,
  },
};

const runExample = {
  id: exampleIds.run,
  sessionId: exampleIds.session,
  sessionNumber: 42,
  stageId: exampleIds.stage,
  stageName: "Plan",
  stageSlug: "plan",
  status: "success",
  attemptCount: 1,
  createdAt,
  startedAt: "2026-01-01T12:01:00Z",
  completedAt: finishedAt,
  artifactId: exampleIds.artifact,
  artifactCoverage: "available",
  transcriptAvailability: "not_exposed",
  canonicalUrl: `${canonicalUrl}#wallie-run-${exampleIds.run}`,
};

const exampleBase = factoryApiPrefix
  .replace("{workspaceId}", exampleIds.workspace)
  .replace("{factoryId}", exampleIds.factory);
const receiptExample = {
  receiptId: exampleIds.receipt,
  sessionId: exampleIds.session,
  sessionNumber: 42,
  workspaceSlug: "example-workspace",
  canonicalUrl,
  conversationUrl: `${exampleBase}/sessions/${exampleIds.session}/conversation`,
  replayed: false,
};

const feedbackReceipt = {
  ...receiptExample,
  phaseStatus: "rejected",
  jobId: exampleIds.job,
  runId: exampleIds.nextRun,
  feedbackBatchId: exampleIds.feedback,
  executionExhausted: false,
};

export const referenceOperations = [
  operation("get", factoryReadRoutes.sessions.path, {
    title: "List sessions",
    description:
      "Lists sessions in the approved repository, newest first. Use items[0].id to read the first session, if present.",
    fields: pageFields,
    query: { limit: "1" },
    status: 200,
    response: { items: [sessionExample], nextCursor: null },
  }),
  operation("get", factoryReadRoutes.session.path, {
    title: "Get a session",
    description:
      "Returns the same session record as the list, with timestamps, current stage and run IDs, and the browser canonicalUrl. The review field is null when there is no available current review. Otherwise it identifies the exact stage, artifact version, producing attempt, and review revision, plus any pending clarification.",
    fields: [sessionField],
    status: 200,
    response: sessionExample,
  }),
  operation("get", factoryReadRoutes.conversation.path, {
    title: "List conversation messages",
    description:
      "Returns messages in ascending sequence within a page, along with related sources. Message bodyHtml is sanitized HTML, not Markdown. Messages can include a source, run, attempt, or artifact reference, and bodyTruncated indicates that text was shortened.",
    fields: [
      sessionField,
      [
        "cursor",
        "Query",
        "Optional nextCursor for the same direction, or resumeCursor with after.",
      ],
      pageFields[1],
      [
        "direction",
        "Query",
        "Optional; defaults to before (newest page without a cursor). Use after to read forward.",
      ],
    ],
    status: 200,
    response: {
      canonicalUrl,
      items: [
        {
          sequence: 1,
          kind: "initial_prompt",
          authorKind: "user",
          authorLabel: "Requester",
          createdAt,
          bodyHtml: "<p>Add a health check.</p>",
          bodyTruncated: false,
          runId: null,
          attemptCount: null,
          artifactId: null,
          source: null,
        },
      ],
      sources: [],
      nextCursor: null,
      resumeCursor: "example-resume-cursor",
    },
  }),
  operation("get", factoryReadRoutes.runs.path, {
    title: "List runs",
    description:
      "Lists runs in the approved repository, newest first. Filter to one session with its UUID, and keep that filter when following the cursor.",
    fields: [
      ...pageFields,
      ["sessionId", "Query", "Optional session UUID. Omit to list runs across eligible sessions."],
    ],
    query: { sessionId: exampleIds.session, limit: "1" },
    status: 200,
    response: { items: [runExample], nextCursor: null },
  }),
  operation("get", factoryReadRoutes.run.path, {
    title: "Get a run",
    description:
      "Returns the run's stage, status, attempt count, and timestamps. artifactCoverage is available or unavailable. If artifactId is present, use it with sessionId to fetch that version. transcriptAvailability is expired or not_exposed; no transcript body is returned.",
    fields: [["runId", "Path", "Required run UUID from a run, session, or command receipt."]],
    status: 200,
    response: runExample,
  }),
  operation("get", factoryReadRoutes.artifact.path, {
    title: "Get an artifact version",
    description:
      "Returns one immutable artifact version, not the latest for the stage. bodyHtml is sanitized HTML. Provenance includes the producing run and attempt, the checkpoint run, and the recorded 40-character commit SHA. href opens this version in Wallie.",
    fields: [
      sessionField,
      ["artifactId", "Path", "Required UUID of the exact version, as returned by a review or run."],
    ],
    status: 200,
    response: {
      id: exampleIds.artifact,
      sessionId: exampleIds.session,
      sessionNumber: 42,
      stageId: exampleIds.stage,
      stageSlug: "plan",
      version: 2,
      createdAt: finishedAt,
      bodyHtml: "<p>Check service health.</p>",
      provenance: {
        runId: exampleIds.run,
        attemptCount: 1,
        checkpointRunId: exampleIds.run,
        commitSha: "1234567890123456789012345678901234567890",
      },
      canonicalUrl,
      href: `${canonicalUrl}?${artifactQuery}`,
    },
  }),
  operation("post", factoryMutationRoutes.create.path, {
    title: "Create a session",
    description:
      "Creates a session with phaseStatus: in_progress and queues its initial job and run. Use a published agent and the writable repository allowed by the grant. A new session returns 201; replaying the same command returns 200 and the original receipt with replayed: true. Neither response confirms execution or delivery.",
    fields: [
      ["title", "JSON", "Required text, up to 200 characters."],
      ["prompt", "JSON", "Required text, up to 20,000 characters."],
      ["agentId", "JSON", "Required published agent UUID."],
      ["repositoryId", "JSON", "Required Wallie repository UUID matching the grant."],
      [
        "draftSpecification",
        "JSON",
        "Optional boolean. Default false; set true to draft a specification.",
      ],
      [
        "workflowSelection",
        "JSON",
        "Optional exact published selection: an object with workflowId and activationId (both UUIDs). Omit when draftSpecification is true.",
      ],
    ],
    body: {
      title: "Add a health check",
      prompt: "Plan a health check for the service.",
      agentId: exampleIds.agent,
      repositoryId: exampleIds.repository,
    },
    status: 201,
    response: {
      ...receiptExample,
      phaseStatus: "in_progress",
      jobId: exampleIds.job,
      runId: exampleIds.run,
    },
  }),
  operation("post", factoryMutationRoutes.follow_up.path, {
    title: "Request a follow-up",
    description:
      "Records feedback on the exact current review and requests a rerun of the same stage. The receipt has phaseStatus: rejected, even if a successor run is queued. If a clarification is pending, answer it first; a follow-up will return 409 clarification_required.",
    fields: [
      sessionField,
      ["stageId", "JSON", "Required stage UUID from the current review."],
      ...exactReviewFields,
      ["feedback", "JSON", "Required feedback text, up to 4,000 characters."],
    ],
    body: { stageId: exampleIds.stage, ...exactReview, feedback: "Include the failure response." },
    status: 200,
    response: feedbackReceipt,
  }),
  operation("post", factoryMutationRoutes.answer_clarification.path, {
    title: "Answer a clarification",
    description:
      "Records an answer to the current specification question and requests a rerun of that stage. Use the pending clarification and exact artifact fields from the same review. The receipt has phaseStatus: rejected and includes the clarificationId.",
    fields: [
      sessionField,
      ["clarificationId", "Path", "Required UUID from review.clarification.id."],
      ...exactReviewFields,
      ["answer", "JSON", "Required answer text, up to 2,000 characters."],
    ],
    body: { ...exactReview, answer: "Return 503 if the service is not ready." },
    status: 200,
    response: { ...feedbackReceipt, clarificationId: exampleIds.clarification },
  }),
  operation("post", factoryMutationRoutes.cancel.path, {
    title: "Cancel a run",
    description:
      "Cancels active work for an in-progress session only if it still matches the expected run. A run can be queued, started, or running. The run becomes canceled and the session goes to rejected. The receipt reports jobIds and runIds. This does not roll back an artifact, commit, or delivery.",
    fields: [
      sessionField,
      ["expectedRunId", "JSON", "Required UUID of the current run you intend to stop."],
    ],
    body: { expectedRunId: exampleIds.run },
    status: 200,
    response: {
      ...receiptExample,
      phaseStatus: "rejected",
      jobIds: [exampleIds.job],
      runIds: [exampleIds.run],
    },
  }),
];

export type ReferenceOperation = (typeof referenceOperations)[number];
