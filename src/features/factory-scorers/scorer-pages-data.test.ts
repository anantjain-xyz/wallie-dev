import { beforeEach, expect, it, vi } from "vitest";

import { FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION } from "@/lib/factory-definitions/schema";

import { loadScorerDetail, readSavedScorerRevision } from "./scorer-pages-data";

const mocks = vi.hoisted(() => ({
  selectCurrentFactoryActivation: vi.fn(),
  selectStoredFactoryDefinition: vi.fn(),
  readVerifiedFactoryDefinition: vi.fn(),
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
vi.mock("@/lib/factory-definitions/stored-definition", () => ({
  readVerifiedFactoryDefinition: mocks.readVerifiedFactoryDefinition,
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
const pinned = { id: "9f300000-0000-4000-8000-000000000005", revision_number: 1 };
const workspaceId = "9f300000-0000-4000-8000-000000000001";
const factoryId = "9f300000-0000-4000-8000-000000000002";
const supabase = {};
const scope = { workspaceId, factory: { id: factoryId }, supabase } as unknown as Parameters<
  typeof loadScorerDetail
>[0];

/** Release #4 is in force and pins `revisionIds`. */
function releasePinning(revisionIds: readonly string[]) {
  mocks.selectCurrentFactoryActivation.mockResolvedValue({
    data: { activation_number: 4, revision_id: "9f300000-0000-4000-8000-000000000006" },
  });
  mocks.selectStoredFactoryDefinition.mockResolvedValue({
    data: { definition_json: "{}", canonical_digest: "digest" },
  });
  mocks.readVerifiedFactoryDefinition.mockReturnValue({
    schemaVersion: FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION,
    scorerRevisionIds: revisionIds,
  });
}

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
  releasePinning([pinned.id]);
  mocks.listFactoryScorerRevisionsByIds.mockRejectedValue(new Error("timeout"));
  await expect(loadScorerDetail(scope, { scorerId })).resolves.toMatchObject({
    selected: latest,
    inRelease: null,
    activationNumber: null,
    activePins: [],
    releaseUnavailable: true,
  });
  expect(mocks.listFactoryScorerRevisionsByIds).toHaveBeenCalledWith(supabase, {
    workspaceId,
    factoryId,
    revisionIds: [pinned.id],
    scorerIds: [scorerId],
  });
});

it("opens on the latest revision when the pinned one cannot be read, and still names the pin", async () => {
  releasePinning([pinned.id]);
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
    activationNumber: 4,
    activePins: [pinned.id],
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

it("reads the revision a save created by id, apart from the history page", async () => {
  mocks.listFactoryScorerRevisionsByIds.mockResolvedValueOnce([{ ...pinned, scorer_id: scorerId }]);
  await expect(
    readSavedScorerRevision(scope, { scorerId, revisionId: pinned.id }),
  ).resolves.toEqual(pinned);
  expect(mocks.listFactoryScorerRevisionsByIds).toHaveBeenCalledWith(supabase, {
    workspaceId,
    factoryId,
    revisionIds: [pinned.id],
    scorerIds: [scorerId],
  });

  // Another scorer's revision, or a failed read, leaves the page without the notice.
  mocks.listFactoryScorerRevisionsByIds.mockResolvedValueOnce([]);
  await expect(
    readSavedScorerRevision(scope, { scorerId, revisionId: pinned.id }),
  ).resolves.toBeNull();
  mocks.listFactoryScorerRevisionsByIds.mockRejectedValueOnce(new Error("timeout"));
  await expect(
    readSavedScorerRevision(scope, { scorerId, revisionId: pinned.id }),
  ).resolves.toBeNull();
});
