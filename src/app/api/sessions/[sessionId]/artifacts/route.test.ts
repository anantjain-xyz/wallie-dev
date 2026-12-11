import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseServerClient: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
}));

vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: mocked.getSupabaseUserOrNull,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { GET } from "./route";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const STAGE_ID = "22222222-2222-4222-8222-222222222222";
const PIPELINE_ID = "33333333-3333-4333-8333-333333333333";
const WORKSPACE_ID = "44444444-4444-4444-8444-444444444444";

function routeContext(sessionId = SESSION_ID) {
  return { params: Promise.resolve({ sessionId }) };
}

function request(query: string) {
  return new Request(`http://localhost/api/sessions/${SESSION_ID}/artifacts?${query}`);
}

function buildSupabaseMock({
  artifactRows = [],
  feedbackError = null,
  feedbackRows = [],
  runError = null,
  runRows = [],
  sessionRow = { id: SESSION_ID, pipeline_id: PIPELINE_ID, workspace_id: WORKSPACE_ID },
  stageError = null,
  stageRow = { id: STAGE_ID, pipeline_id: PIPELINE_ID, slug: "build" },
}: {
  artifactRows?: Array<{
    artifact_json?: unknown;
    created_at: string;
    id: string;
    stage_slug: string;
    stage_id?: string;
    session_id?: string;
    version: number;
  }>;
  feedbackError?: { message: string } | null;
  feedbackRows?: Array<{
    created_at?: string;
    feedback_text?: string;
    target_version: number;
    stage_id?: string;
    stage_slug?: string;
  }>;
  runError?: { message: string } | null;
  runRows?: Array<{
    stage_id?: string;
    stage_slug?: string;
    created_at?: string;
    finished_at: string;
    model_name: string;
    model_provider: string;
    status: string;
  }>;
  sessionRow?: {
    id: string;
    pipeline_id: string;
    workspace_id: string;
    current_stage_id?: string;
    current_artifact_id?: string | null;
    current_artifact_version?: number;
  } | null;
  stageError?: { message: string } | null;
  stageRow?: { id: string; pipeline_id: string; slug: string } | null;
} = {}) {
  const selects: string[] = [];
  const filters: Array<[string, unknown]> = [];
  const tableFilters: Array<[string, string, unknown]> = [];
  const currentArtifact = artifactRows
    .filter((row) => !row.stage_id || row.stage_id === STAGE_ID)
    .sort((left, right) => right.version - left.version)[0];
  const rowsByTable: Record<string, Record<string, unknown>[]> = {
    sessions: sessionRow
      ? [
          {
            current_stage_id: STAGE_ID,
            current_artifact_id: currentArtifact?.id ?? null,
            current_artifact_version: currentArtifact?.version ?? 0,
            ...sessionRow,
          },
        ]
      : [],
    session_selected_stages: stageRow
      ? [{ session_id: SESSION_ID, workspace_id: WORKSPACE_ID, stage: stageRow }]
      : [],
    session_artifacts: artifactRows.map((row) => ({
      session_id: SESSION_ID,
      stage_id: STAGE_ID,
      ...row,
    })),
    session_artifact_feedback: feedbackRows.map((row) => ({
      session_id: SESSION_ID,
      stage_id: STAGE_ID,
      ...row,
    })),
    agent_runs: runRows.map((row) => ({ session_id: SESSION_ID, stage_id: STAGE_ID, ...row })),
    session_git_checkpoints: [],
    session_validation_evidence: [],
    session_validation_assets: [],
    session_visual_proof_assets: [],
  };
  const errorsByTable: Record<string, { message: string } | null> = {
    session_selected_stages: stageError,
    session_artifact_feedback: feedbackError,
    agent_runs: runError,
  };
  const valueAt = (row: Record<string, unknown>, column: string): unknown =>
    column.split(".").reduce<unknown>((value, key) => {
      return value && typeof value === "object"
        ? (value as Record<string, unknown>)[key]
        : undefined;
    }, row);

  return {
    client: {
      from(table: string) {
        if (!rowsByTable[table]) throw new Error(`Unexpected table ${table}`);
        let rows = [...rowsByTable[table]];
        const error = errorsByTable[table] ?? null;
        const builder = {
          select(columns: string) {
            selects.push(
              table === "session_artifact_feedback"
                ? "feedback"
                : table === "agent_runs"
                  ? "runs"
                  : columns,
            );
            return builder;
          },
          eq(column: string, value: unknown) {
            filters.push([column, value]);
            tableFilters.push([table, column, value]);
            rows = rows.filter((row) => valueAt(row, column) === value);
            return builder;
          },
          limit(count: number) {
            rows = rows.slice(0, count);
            return builder;
          },
          maybeSingle: async () => ({ data: error ? null : (rows[0] ?? null), error }),
          order(column: string, { ascending }: { ascending: boolean }) {
            rows.sort((left, right) => {
              const a = valueAt(left, column);
              const b = valueAt(right, column);
              const comparison =
                typeof a === "number" && typeof b === "number"
                  ? a - b
                  : String(a).localeCompare(String(b));
              return ascending ? comparison : -comparison;
            });
            return builder;
          },
          then<TResult1 = { data: typeof rows | null; error: typeof error }, TResult2 = never>(
            onfulfilled?:
              | ((value: {
                  data: typeof rows | null;
                  error: typeof error;
                }) => TResult1 | PromiseLike<TResult1>)
              | null,
            onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
          ) {
            return Promise.resolve({ data: error ? null : rows, error }).then(
              onfulfilled,
              onrejected,
            );
          },
        };
        return builder;
      },
    },
    filters,
    tableFilters,
    selects,
    rowsByTable,
  };
}

describe("GET /api/sessions/[sessionId]/artifacts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.getSupabaseUserOrNull.mockResolvedValue({ id: "user-1" });
  });

  it("returns version metadata with attempt, author, and changes-requested markers", async () => {
    const supabase = buildSupabaseMock({
      artifactRows: [
        {
          created_at: "2026-06-07T11:00:00.000Z",
          id: "artifact-2",
          stage_slug: "build",
          version: 2,
        },
        {
          created_at: "2026-06-07T10:00:00.000Z",
          id: "artifact-1",
          stage_slug: "build",
          version: 1,
        },
      ],
      feedbackRows: [{ target_version: 1 }],
      runRows: [
        {
          created_at: "2026-06-07T09:50:00.000Z",
          finished_at: "2026-06-07T10:00:05.000Z",
          model_name: "opus",
          model_provider: "claude-code",
          status: "success",
        },
        {
          created_at: "2026-06-07T10:50:00.000Z",
          finished_at: "2026-06-07T11:00:05.000Z",
          model_name: "gpt-5",
          model_provider: "codex",
          status: "success",
        },
      ],
    });
    mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);

    const result = await GET(request("stage=build"), routeContext());

    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toEqual({
      artifacts: [
        {
          attempt: 2,
          authorLabel: "Codex (gpt-5)",
          changesRequested: false,
          createdAt: "2026-06-07T11:00:00.000Z",
          id: "artifact-2",
          stageSlug: "build",
          version: 2,
        },
        {
          attempt: 1,
          authorLabel: "Claude Code (opus)",
          changesRequested: true,
          createdAt: "2026-06-07T10:00:00.000Z",
          id: "artifact-1",
          stageSlug: "build",
          version: 1,
        },
      ],
      latestFeedback: null,
    });
    expect(supabase.selects).toContain("created_at, id, stage_slug, version");
    expect(supabase.selects).toContain("feedback");
    expect(supabase.selects).toContain("runs");
  });

  it("returns the newest feedback for the highest rejected version", async () => {
    const supabase = buildSupabaseMock({
      artifactRows: [
        {
          created_at: "2026-06-07T11:00:00.000Z",
          id: "artifact-2",
          stage_slug: "build",
          version: 2,
        },
        {
          created_at: "2026-06-07T10:00:00.000Z",
          id: "artifact-1",
          stage_slug: "build",
          version: 1,
        },
      ],
      feedbackRows: [
        {
          created_at: "2026-06-07T12:30:00.000Z",
          feedback_text: "Older version.",
          target_version: 1,
        },
        { created_at: "2026-06-07T12:00:00.000Z", feedback_text: "First pass.", target_version: 2 },
        { created_at: "2026-06-07T12:10:00.000Z", feedback_text: "Add a test.", target_version: 2 },
        { created_at: "2026-06-07T12:20:00.000Z", feedback_text: "   ", target_version: 2 },
      ],
    });
    mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);

    const result = await GET(request("stage=build"), routeContext());

    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toMatchObject({
      latestFeedback: { createdAt: "2026-06-07T12:10:00.000Z", text: "Add a test.", version: 2 },
    });
  });

  it("maps authors from post-reset runs only when older successful runs remain", async () => {
    const supabase = buildSupabaseMock({
      artifactRows: [
        {
          created_at: "2026-06-08T10:00:00.000Z",
          id: "artifact-1",
          stage_slug: "build",
          version: 1,
        },
      ],
      runRows: [
        {
          created_at: "2026-06-07T09:50:00.000Z",
          finished_at: "2026-06-07T10:00:05.000Z",
          model_name: "opus",
          model_provider: "claude-code",
          status: "success",
        },
        {
          created_at: "2026-06-07T10:50:00.000Z",
          finished_at: "2026-06-07T11:00:05.000Z",
          model_name: "gpt-4.1",
          model_provider: "codex",
          status: "success",
        },
        {
          created_at: "2026-06-08T09:50:00.000Z",
          finished_at: "2026-06-08T10:00:05.000Z",
          model_name: "gpt-5",
          model_provider: "codex",
          status: "success",
        },
      ],
    });
    mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);

    const result = await GET(request("stage=build"), routeContext());
    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toEqual({
      artifacts: [
        {
          attempt: 1,
          authorLabel: "Codex (gpt-5)",
          changesRequested: false,
          createdAt: "2026-06-08T10:00:00.000Z",
          id: "artifact-1",
          stageSlug: "build",
          version: 1,
        },
      ],
      latestFeedback: null,
    });
  });

  it("returns Agent while the post-reset producing run is not yet marked success", async () => {
    const supabase = buildSupabaseMock({
      artifactRows: [
        {
          created_at: "2026-06-08T10:00:00.000Z",
          id: "artifact-1",
          stage_slug: "build",
          version: 1,
        },
      ],
      runRows: [
        {
          created_at: "2026-06-07T09:50:00.000Z",
          finished_at: "2026-06-07T10:00:05.000Z",
          model_name: "opus",
          model_provider: "claude-code",
          status: "success",
        },
        {
          created_at: "2026-06-07T10:50:00.000Z",
          finished_at: "2026-06-07T11:00:05.000Z",
          model_name: "gpt-4.1",
          model_provider: "codex",
          status: "success",
        },
      ],
    });
    mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);

    const result = await GET(request("stage=build"), routeContext());
    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toEqual({
      artifacts: [
        {
          attempt: 1,
          authorLabel: "Agent",
          changesRequested: false,
          createdAt: "2026-06-08T10:00:00.000Z",
          id: "artifact-1",
          stageSlug: "build",
          version: 1,
        },
      ],
      latestFeedback: null,
    });
  });

  it("returns 500 when feedback or agent-run metadata queries fail", async () => {
    const feedbackFailure = buildSupabaseMock({
      artifactRows: [
        {
          created_at: "2026-06-07T10:00:00.000Z",
          id: "artifact-1",
          stage_slug: "build",
          version: 1,
        },
      ],
      feedbackError: { message: "feedback unavailable" },
    });
    mocked.createSupabaseServerClient.mockResolvedValue(feedbackFailure.client);

    const feedbackResult = await GET(request("stage=build"), routeContext());
    expect(feedbackResult.status).toBe(500);
    await expect(feedbackResult.json()).resolves.toEqual({ error: "feedback unavailable" });

    const runFailure = buildSupabaseMock({
      artifactRows: [
        {
          created_at: "2026-06-07T10:00:00.000Z",
          id: "artifact-1",
          stage_slug: "build",
          version: 1,
        },
      ],
      runError: { message: "runs unavailable" },
    });
    mocked.createSupabaseServerClient.mockResolvedValue(runFailure.client);

    const runResult = await GET(request("stage=build"), routeContext());
    expect(runResult.status).toBe(500);
    await expect(runResult.json()).resolves.toEqual({ error: "runs unavailable" });
  });

  it("returns one requested body with sanitized server-rendered Markdown", async () => {
    const supabase = buildSupabaseMock({
      artifactRows: [
        {
          artifact_json:
            "# Safe\n\n<script>alert(1)</script> [bad](javascript:alert(2))\n\n| A | B |\n| - | - |\n| x | y |\n\n- [x] done",
          created_at: "2026-06-07T10:00:00.000Z",
          id: "artifact-1",
          stage_slug: "build",
          version: 1,
        },
      ],
    });
    mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);

    const result = await GET(request("stage=build&version=1"), routeContext());
    const payload = (await result.json()) as {
      artifact: { payload: string; sanitizedHtml: string; version: number };
    };

    expect(result.status).toBe(200);
    expect(payload.artifact.version).toBe(1);
    expect(payload.artifact.sanitizedHtml).toContain("<h1");
    expect(payload.artifact.sanitizedHtml).toContain("<table");
    expect(payload.artifact.sanitizedHtml).toContain('type="checkbox"');
    expect(payload.artifact.sanitizedHtml).toContain('aria-label="Table"');
    expect(payload.artifact.sanitizedHtml).toContain("artifact-table-scroll");
    expect(payload.artifact.sanitizedHtml).not.toContain("<script");
    expect(payload.artifact.sanitizedHtml).not.toContain("javascript:");
    expect(supabase.filters).toContainEqual(["version", 1]);
  });

  const EVIDENCE_ARTIFACT_ID = "55555555-5555-4555-8555-555555555555";
  const EVIDENCE_RUN_ID = "66666666-6666-4666-8666-666666666666";
  const EVIDENCE_ASSET_ID = "77777777-7777-4777-8777-777777777777";
  const EVIDENCE_COMMIT = "a".repeat(40);
  const EVIDENCE_MARKDOWN =
    "[Review evidence](wallie-evidence:checks/report)\n\n[PR description and evidence](/vercel/sandbox/docs/evidence/comments-toggle-pr-description.md)";

  function artifactEvidenceMock(markdown = EVIDENCE_MARKDOWN) {
    const supabase = buildSupabaseMock({
      artifactRows: [
        {
          id: EVIDENCE_ARTIFACT_ID,
          stage_slug: "build",
          version: 1,
          created_at: "2026-06-07T10:00:00.000Z",
          artifact_json: markdown,
        },
        {
          id: "88888888-8888-4888-8888-888888888888",
          stage_slug: "build",
          version: 2,
          created_at: "2026-06-07T11:00:00.000Z",
          artifact_json: "Newer output with the same evidence key",
        },
      ],
    });
    supabase.rowsByTable.session_git_checkpoints = [
      {
        artifact_id: EVIDENCE_ARTIFACT_ID,
        run_id: EVIDENCE_RUN_ID,
        session_id: SESSION_ID,
        workspace_id: WORKSPACE_ID,
        output_sha: EVIDENCE_COMMIT,
      },
    ];
    supabase.rowsByTable.session_validation_evidence = [
      {
        run_id: EVIDENCE_RUN_ID,
        session_id: SESSION_ID,
        workspace_id: WORKSPACE_ID,
        commit_sha: EVIDENCE_COMMIT,
      },
    ];
    supabase.rowsByTable.session_validation_assets = [
      {
        id: EVIDENCE_ASSET_ID,
        evidence_key: "checks/report",
        run_id: EVIDENCE_RUN_ID,
        session_id: SESSION_ID,
        workspace_id: WORKSPACE_ID,
      },
      {
        id: "newer-asset",
        evidence_key: "checks/report",
        run_id: "newer-run",
        session_id: SESSION_ID,
        workspace_id: WORKSPACE_ID,
      },
    ];
    mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);
    return supabase;
  }

  it.each(["wallie-evidence:", "wallie%2Devidence:"])(
    "renders retained evidence for the exact historical artifact with alias %s and disables its sandbox-local link",
    async (scheme) => {
      const markdown = EVIDENCE_MARKDOWN.replace("wallie-evidence:", scheme);
      const supabase = artifactEvidenceMock(markdown);
      const result = await GET(
        request(`stage=build&artifactId=${EVIDENCE_ARTIFACT_ID}`),
        routeContext(),
      );
      expect(result.status).toBe(200);
      const { artifact } = await result.json();
      expect(artifact.id).toBe(EVIDENCE_ARTIFACT_ID);
      expect(artifact.payload).toBe(markdown);
      expect(artifact.sanitizedHtml).toContain(
        `href="/api/sessions/${SESSION_ID}/validation-evidence/assets/${EVIDENCE_ASSET_ID}?artifactId=${EVIDENCE_ARTIFACT_ID}"`,
      );
      expect(artifact.sanitizedHtml).not.toContain("newer-asset");
      expect(artifact.sanitizedHtml).not.toContain('href="/vercel/sandbox');
      expect(artifact.sanitizedHtml).toContain("Evidence unavailable");
      expect(supabase.tableFilters).toContainEqual([
        "session_git_checkpoints",
        "artifact_id",
        EVIDENCE_ARTIFACT_ID,
      ]);
    },
  );

  it("renders unresolved legacy evidence as unavailable while preserving immutable Markdown", async () => {
    const supabase = artifactEvidenceMock();
    supabase.rowsByTable.session_git_checkpoints = [];
    const result = await GET(request("stage=build&version=1"), routeContext());
    expect(result.status).toBe(200);
    const { artifact } = await result.json();
    expect(artifact.payload).toBe(EVIDENCE_MARKDOWN);
    expect(artifact.sanitizedHtml.match(/Evidence unavailable/g)).toHaveLength(2);
    expect(artifact.sanitizedHtml).not.toContain("href=");
    expect(supabase.tableFilters.some(([table]) => table === "session_validation_assets")).toBe(
      false,
    );
  });

  it("does not resolve an artifact alias through a different run's receipt or assets", async () => {
    const supabase = artifactEvidenceMock();
    supabase.rowsByTable.session_validation_evidence[0]!.run_id = "newer-run";
    const result = await GET(
      request(`stage=build&artifactId=${EVIDENCE_ARTIFACT_ID}`),
      routeContext(),
    );
    expect(result.status).toBe(200);
    const { artifact } = await result.json();
    expect(artifact.sanitizedHtml.match(/Evidence unavailable/g)).toHaveLength(2);
    expect(artifact.sanitizedHtml).not.toContain("href=");
    expect(supabase.tableFilters.some(([table]) => table === "session_validation_assets")).toBe(
      false,
    );
  });

  it.each(["latest=true", "version=1"])(
    "loads the exact artifact after its selected stage is renamed (%s)",
    async (selector) => {
      const artifact = {
        artifact_json: "# Review this original output",
        created_at: "2026-06-07T10:00:00.000Z",
        id: "artifact-before-rename",
        stage_id: STAGE_ID,
        stage_slug: "build",
        version: 1,
      };
      const supabase = buildSupabaseMock({
        artifactRows: [
          {
            ...artifact,
            id: "wrong-stage",
            stage_id: "another-stage",
            stage_slug: "implement",
            version: 2,
          },
          artifact,
        ],
        stageRow: { id: STAGE_ID, pipeline_id: PIPELINE_ID, slug: "implement" },
      });
      mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);

      const result = await GET(request(`stage=implement&${selector}`), routeContext());
      expect(result.status).toBe(200);
      await expect(result.json()).resolves.toMatchObject({
        artifact: {
          id: artifact.id,
          stageSlug: "implement",
          version: 1,
          payload: artifact.artifact_json,
        },
      });
      expect(artifact.stage_slug).toBe("build");
      expect(supabase.tableFilters).toContainEqual(["session_artifacts", "stage_id", STAGE_ID]);
      expect(supabase.tableFilters).toContainEqual([
        "session_selected_stages",
        "stage.pipeline_id",
        PIPELINE_ID,
      ]);
    },
  );

  it("keeps renamed-stage versions, feedback, and authors bound to the selected stage ID", async () => {
    const supabase = buildSupabaseMock({
      stageRow: { id: STAGE_ID, pipeline_id: PIPELINE_ID, slug: "implement" },
      artifactRows: [
        {
          created_at: "2026-06-07T10:00:00.000Z",
          id: "artifact-1",
          stage_slug: "build",
          version: 1,
        },
      ],
      feedbackRows: [{ stage_slug: "build", target_version: 1 }],
      runRows: [
        {
          stage_id: "another-stage",
          stage_slug: "implement",
          finished_at: "2026-06-07T10:00:01.000Z",
          model_provider: "cursor",
          model_name: "wrong",
          status: "success",
        },
        {
          stage_slug: "build",
          finished_at: "2026-06-07T10:00:05.000Z",
          model_provider: "codex",
          model_name: "gpt-5",
          status: "success",
        },
      ],
    });
    mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);

    const result = await GET(request("stage=implement"), routeContext());
    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toMatchObject({
      artifacts: [
        {
          id: "artifact-1",
          stageSlug: "implement",
          changesRequested: true,
          authorLabel: "Codex (gpt-5)",
        },
      ],
    });
    for (const table of ["session_artifacts", "session_artifact_feedback", "agent_runs"]) {
      expect(supabase.tableFilters).toContainEqual([table, "stage_id", STAGE_ID]);
    }
  });

  it.each([
    { stageRow: null, expectedStatus: 404 },
    {
      stageRow: { id: STAGE_ID, pipeline_id: "another-pipeline", slug: "build" },
      expectedStatus: 404,
    },
    { stageError: { message: "stage unavailable" }, expectedStatus: 500 },
  ])(
    "does not load artifacts without a verified selected stage ($expectedStatus)",
    async ({ expectedStatus, ...options }) => {
      const supabase = buildSupabaseMock(options);
      mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);
      const result = await GET(request("stage=build&latest=true"), routeContext());
      expect(result.status).toBe(expectedStatus);
      expect(supabase.tableFilters.some(([table]) => table === "session_artifacts")).toBe(false);
    },
  );

  it("requires a stage and rejects conflicting body selectors", async () => {
    mocked.createSupabaseServerClient.mockResolvedValue(buildSupabaseMock().client);

    const missingStage = await GET(request("version=1"), routeContext());
    const conflicting = await GET(request("stage=build&version=1&latest=true"), routeContext());

    expect(missingStage.status).toBe(400);
    expect(conflicting.status).toBe(400);
    expect(mocked.createSupabaseServerClient).not.toHaveBeenCalled();
  });

  const LEGACY_ARTIFACT_ID = "aaaaaaaa-1111-4111-8111-111111111111";
  const CURRENT_ARTIFACT_ID = "bbbbbbbb-2222-4222-8222-222222222222";
  const legacyDuplicateArtifacts = [
    {
      id: LEGACY_ARTIFACT_ID,
      stage_id: STAGE_ID,
      stage_slug: "old-build",
      version: 1,
      created_at: "2026-06-01T00:00:00Z",
      artifact_json: "Legacy output",
    },
    {
      id: CURRENT_ARTIFACT_ID,
      stage_id: STAGE_ID,
      stage_slug: "build",
      version: 1,
      created_at: "2026-06-02T00:00:00Z",
      artifact_json: "Actual review output",
    },
  ];

  it("uses the exact current pointer even when legacy stage/version is duplicated", async () => {
    const supabase = buildSupabaseMock({
      artifactRows: legacyDuplicateArtifacts,
      sessionRow: {
        id: SESSION_ID,
        pipeline_id: PIPELINE_ID,
        workspace_id: WORKSPACE_ID,
        current_stage_id: STAGE_ID,
        current_artifact_version: 1,
        current_artifact_id: CURRENT_ARTIFACT_ID,
      },
    });
    mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);
    const result = await GET(request("stage=build&latest=true"), routeContext());
    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toMatchObject({
      artifact: { id: CURRENT_ARTIFACT_ID, payload: "Actual review output" },
    });
    expect(supabase.tableFilters).toContainEqual(["session_artifacts", "id", CURRENT_ARTIFACT_ID]);
  });

  it("does not fall back to a current version when the authoritative pointer is null", async () => {
    const supabase = buildSupabaseMock({
      artifactRows: legacyDuplicateArtifacts,
      sessionRow: {
        id: SESSION_ID,
        pipeline_id: PIPELINE_ID,
        workspace_id: WORKSPACE_ID,
        current_stage_id: STAGE_ID,
        current_artifact_version: 1,
        current_artifact_id: null,
      },
    });
    mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);
    const result = await GET(request("stage=build&latest=true"), routeContext());
    expect(result.status).toBe(409);
    await expect(result.json()).resolves.toMatchObject({ code: "review_artifact_unavailable" });
    expect(supabase.tableFilters.some(([table]) => table === "session_artifacts")).toBe(false);
  });

  it.each([
    { current_artifact_id: "cccccccc-3333-4333-8333-333333333333", current_artifact_version: 1 },
    { current_artifact_id: CURRENT_ARTIFACT_ID, current_artifact_version: 2 },
  ])(
    "fails closed when the current pointer cannot identify its declared current tuple %#",
    async (pointer) => {
      const supabase = buildSupabaseMock({
        artifactRows: legacyDuplicateArtifacts,
        sessionRow: {
          id: SESSION_ID,
          pipeline_id: PIPELINE_ID,
          workspace_id: WORKSPACE_ID,
          ...pointer,
        },
      });
      mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);
      const result = await GET(request("stage=build&latest=true"), routeContext());
      expect(result.status).toBe(409);
      await expect(result.json()).resolves.toMatchObject({ code: "review_artifact_unavailable" });
    },
  );

  it.each(legacyDuplicateArtifacts)(
    "loads the historical body deterministically by artifact ID $id",
    async (artifact) => {
      const supabase = buildSupabaseMock({ artifactRows: legacyDuplicateArtifacts });
      mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);
      const result = await GET(request(`stage=build&artifactId=${artifact.id}`), routeContext());
      expect(result.status).toBe(200);
      await expect(result.json()).resolves.toMatchObject({
        artifact: { id: artifact.id, payload: artifact.artifact_json },
      });
      expect(supabase.tableFilters).toContainEqual(["session_artifacts", "stage_id", STAGE_ID]);
      expect(supabase.tableFilters).toContainEqual(["session_artifacts", "session_id", SESSION_ID]);
    },
  );

  it.each([{ stage_id: "another-stage" }, { session_id: "another-session" }])(
    "does not use a supplied artifact ID outside the selected session/stage %#",
    async (scope) => {
      const supabase = buildSupabaseMock({
        artifactRows: [{ ...legacyDuplicateArtifacts[0]!, ...scope }],
      });
      mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);
      const result = await GET(
        request(`stage=build&artifactId=${LEGACY_ARTIFACT_ID}`),
        routeContext(),
      );
      expect(result.status).toBe(404);
    },
  );

  it("rejects an explicit version that identifies multiple retained artifacts", async () => {
    const supabase = buildSupabaseMock({ artifactRows: legacyDuplicateArtifacts });
    mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);
    const result = await GET(request("stage=build&version=1"), routeContext());
    expect(result.status).toBe(409);
    await expect(result.json()).resolves.toMatchObject({ code: "artifact_version_ambiguous" });
  });

  it("rejects a noncurrent stage's latest body when its maximum version is tied", async () => {
    const supabase = buildSupabaseMock({
      artifactRows: legacyDuplicateArtifacts,
      sessionRow: {
        id: SESSION_ID,
        pipeline_id: PIPELINE_ID,
        workspace_id: WORKSPACE_ID,
        current_stage_id: "other-stage",
      },
    });
    mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);
    const result = await GET(request("stage=build&latest=true"), routeContext());
    expect(result.status).toBe(409);
    await expect(result.json()).resolves.toMatchObject({ code: "artifact_version_ambiguous" });
  });

  it("can load a unique latest historical artifact above duplicated older versions", async () => {
    const artifact = {
      ...legacyDuplicateArtifacts[0]!,
      id: "cccccccc-3333-4333-8333-333333333333",
      version: 2,
    };
    const supabase = buildSupabaseMock({
      artifactRows: [...legacyDuplicateArtifacts, artifact],
      sessionRow: {
        id: SESSION_ID,
        pipeline_id: PIPELINE_ID,
        workspace_id: WORKSPACE_ID,
        current_stage_id: "other-stage",
      },
    });
    mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);
    const result = await GET(request("stage=build&latest=true"), routeContext());
    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toMatchObject({
      artifact: { id: artifact.id, version: 2 },
    });
  });

  it("keeps both legacy artifact IDs available in history metadata", async () => {
    const supabase = buildSupabaseMock({ artifactRows: legacyDuplicateArtifacts });
    mocked.createSupabaseServerClient.mockResolvedValue(supabase.client);
    const result = await GET(request("stage=build"), routeContext());
    expect(result.status).toBe(200);
    const body = await result.json();
    expect(body.artifacts).toHaveLength(2);
    expect(body.artifacts).toEqual(
      expect.arrayContaining(
        legacyDuplicateArtifacts.map(({ id, version }) => expect.objectContaining({ id, version })),
      ),
    );
  });

  it.each([
    "artifactId=invalid",
    `artifactId=${CURRENT_ARTIFACT_ID}&latest=true`,
    `artifactId=${CURRENT_ARTIFACT_ID}&version=1`,
  ])("rejects malformed or competing artifact ID selectors %s", async (selector) => {
    const result = await GET(request(`stage=build&${selector}`), routeContext());
    expect(result.status).toBe(400);
    expect(mocked.createSupabaseServerClient).not.toHaveBeenCalled();
  });
});
