import { beforeEach, expect, it, vi } from "vitest";

import { loadScorerDetail } from "./scorer-pages-data";

const mocks = vi.hoisted(() => ({
  selectCurrentFactoryActivation: vi.fn(),
  selectStoredFactoryDefinition: vi.fn(),
  listFactoryScorerRevisions: vi.fn(),
  listFactoryScorerRevisionsByIds: vi.fn(),
  readFactoryScorer: vi.fn(),
  readFactoryScorerRevision: vi.fn(),
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: vi.fn(),
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: vi.fn(),
  loadAuthenticatedWorkspaceContext: vi.fn(),
}));
vi.mock("@/lib/factory-definitions/storage", () => ({
  selectCurrentFactoryActivation: mocks.selectCurrentFactoryActivation,
  selectStoredFactoryDefinition: mocks.selectStoredFactoryDefinition,
}));
vi.mock("@/lib/factory-scorers/service", () => ({
  listFactoryScorerRevisions: mocks.listFactoryScorerRevisions,
  listFactoryScorerRevisionsByIds: mocks.listFactoryScorerRevisionsByIds,
  readFactoryScorer: mocks.readFactoryScorer,
  readFactoryScorerRevision: mocks.readFactoryScorerRevision,
}));

const scorerId = "9f300000-0000-4000-8000-000000000003";
const latest = {
  id: "9f300000-0000-4000-8000-000000000004",
  revision_number: 2,
  definition: {},
};
const scope = {
  workspaceId: "9f300000-0000-4000-8000-000000000001",
  factory: { id: "9f300000-0000-4000-8000-000000000002" },
  supabase: {},
} as unknown as Parameters<typeof loadScorerDetail>[0];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readFactoryScorer.mockResolvedValue({ id: scorerId, name: "Quality", slug: "quality" });
  mocks.listFactoryScorerRevisions.mockResolvedValue({
    revisions: [latest],
    nextBeforeRevisionNumber: null,
  });
  mocks.readFactoryScorerRevision.mockResolvedValue(latest);
});

it("opens the scorer on its latest revision when the release cannot be read", async () => {
  mocks.selectCurrentFactoryActivation.mockResolvedValue({ error: new Error("timeout") });
  await expect(loadScorerDetail(scope, { scorerId })).resolves.toMatchObject({
    latest,
    selected: latest,
    inRelease: null,
    activePins: [],
    releaseUnavailable: true,
  });
  expect(mocks.listFactoryScorerRevisionsByIds).not.toHaveBeenCalled();
});

it("treats a failed pin lookup as an unread release", async () => {
  mocks.selectCurrentFactoryActivation.mockResolvedValue({ data: null });
  mocks.listFactoryScorerRevisionsByIds.mockRejectedValue(new Error("timeout"));
  await expect(loadScorerDetail(scope, { scorerId })).resolves.toMatchObject({
    selected: latest,
    releaseUnavailable: true,
  });
});

it("opens on the latest revision when the pinned one cannot be read, and still names the pin", async () => {
  const pinned = { id: "9f300000-0000-4000-8000-000000000005", revision_number: 1 };
  mocks.selectCurrentFactoryActivation.mockResolvedValue({ data: null });
  mocks.listFactoryScorerRevisionsByIds.mockResolvedValue([{ ...pinned, scorer_id: scorerId }]);
  mocks.readFactoryScorerRevision.mockImplementation(
    async (_client: unknown, { revisionId }: { revisionId: string }) => {
      if (revisionId === pinned.id) throw new Error("timeout");
      return latest;
    },
  );
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(loadScorerDetail(scope, { scorerId })).resolves.toMatchObject({
    latest,
    selected: latest,
    inRelease: pinned,
    releaseUnavailable: false,
  });
  expect(logged).toHaveBeenCalledOnce();

  // An exact revision link still fails as before when that revision cannot be read.
  await expect(loadScorerDetail(scope, { scorerId, revisionId: pinned.id })).rejects.toThrow(
    "timeout",
  );
  logged.mockRestore();
});

it("reports a readable release with nothing pinned as read", async () => {
  mocks.selectCurrentFactoryActivation.mockResolvedValue({ data: null });
  mocks.listFactoryScorerRevisionsByIds.mockResolvedValue([]);
  await expect(loadScorerDetail(scope, { scorerId })).resolves.toMatchObject({
    inRelease: null,
    releaseUnavailable: false,
  });
});
