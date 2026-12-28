import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseServerClient: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
  loadPinnedFactoryExecution: vi.fn(),
}));

vi.mock("@/lib/factory-definitions/runtime-definition", () => ({
  loadPinnedFactoryExecution: mocked.loadPinnedFactoryExecution,
}));
vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: mocked.getSupabaseUserOrNull,
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { GET } from "./route";

const result = {
  archived_at: null,
  current_artifact_id: "artifact-current",
  current_artifact_version: 0,
  currentStage: {
    description: "Newly inserted stage",
    id: "stage-new",
    name: "New stage",
    position: 1,
    slug: "new-stage",
  },
  current_stage_id: "stage-new",
  id: "51000000-0000-4000-8000-000000000001",
  phase_status: "in_progress" as const,
  rejection_count: 0,
  updated_at: "2026-07-18T16:00:00.000Z",
};

function buildClient(data: typeof result | null = result) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data, error: null }) }),
      }),
    }),
  };
}

describe("GET /api/sessions/[sessionId]/state", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.createSupabaseServerClient.mockResolvedValue(buildClient());
    mocked.getSupabaseUserOrNull.mockResolvedValue({ id: "user-1" });
    mocked.loadPinnedFactoryExecution.mockResolvedValue(null);
  });

  it("refreshes an enrolled session with the compiled stage rather than its edited label", async () => {
    mocked.loadPinnedFactoryExecution.mockResolvedValue({
      stages: [
        { id: "stage-earlier" },
        {
          id: "stage-new",
          name: "Pinned stage",
          slug: "pinned-stage",
          description: "Compiled instructions",
        },
      ],
    });
    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ sessionId: result.id }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      currentStageId: "stage-new",
      currentStage: { slug: "pinned-stage", name: "Pinned stage", position: 2 },
    });
  });

  it("returns the current stage snapshot for targeted realtime reconciliation", async () => {
    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ sessionId: result.id }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      archivedAt: null,
      currentArtifactId: "artifact-current",
      artifactVersion: 0,
      currentStage: result.currentStage,
      currentStageId: "stage-new",
      id: "51000000-0000-4000-8000-000000000001",
      phaseStatus: "in_progress",
      rejectionCount: 0,
      updatedAt: "2026-07-18T16:00:00.000Z",
    });
  });

  it("keeps cross-workspace sessions hidden by RLS", async () => {
    mocked.createSupabaseServerClient.mockResolvedValue(buildClient(null));

    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ sessionId: result.id }),
    });

    expect(response.status).toBe(404);
  });
});
